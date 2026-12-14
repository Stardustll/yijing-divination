import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { buildCalendarInfo, buildTimingCalendarAnchors, matchYingqiToAnchors } from '../src/core/calendar.mjs';
import { classifyQuestion, divine, getMeta, inferCategoryFromQuestion, inspectQuestionClarity } from '../src/core/divine.mjs';
import { buildDirectReadingMessages } from '../src/ai/interpreter.mjs';
import { computeStatisticalProposal, runStrategyOptimization } from '../src/ai/optimizer.mjs';
import { DEFAULT_STRATEGY_CONFIG } from '../src/ai/strategy-schema.mjs';
import { createDatabase } from '../src/db/database.mjs';
import { createAppServer } from '../src/server.mjs';
import { classifyQuestionOffline, computeOfflineStatisticalProposal, divineOffline, inspectQuestionClarityOffline } from '../web/offline-engine.js';

/**
 * 构造指定二进制卦象与动爻位的 6 爻数值数组（index 0 = 初爻）。
 *
 * @param {string} binary 6 位自下而上二进制字符串
 * @param {number[]} [movingPositions=[]] 1-based 动爻位置数组
 * @returns {number[]} 长度 6 的爻值数组
 */
function linesFromBinary(binary, movingPositions = []) {
  const movingSet = new Set(movingPositions);
  return [...binary].map((bit, idx) => {
    const pos = idx + 1;
    if (bit === '1') return movingSet.has(pos) ? 9 : 7;
    return movingSet.has(pos) ? 6 : 8;
  });
}

test('策略精度-1：修复 supportedByMoving 自生自扶与失效动爻误扶 Bug', () => {
  // 天山遁（001111）申月甲申日，唯二爻午火动（申月火囚、申日不生不扶、且午化亥水回头克）
  const dunChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001111', [2]),
    question: '验证独动休囚爻不可自生自扶',
    category: 'career',
    ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲申' }
  });
  const l2 = dunChart.liuyao.lines[1];
  assert.equal(l2.branch, '午');
  assert.equal(l2.element, '火');
  assert.equal(l2.isMoving, true);
  assert.equal(l2.relations.huitouke, true);
  assert.equal(l2.isStrong, false, '休囚无外援之独动爻绝不可自己判定为 isStrong=true');

  // 但当四爻同样为午火有效发动生扶二爻时，他爻有效动爻生扶依然生效
  const dunDualMove = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001111', [2, 4]),
    question: '验证有效他爻动扶生效',
    category: 'career',
    ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲申' }
  });
  assert.equal(dunDualMove.liuyao.lines[3].element, '火');
  assert.equal(dunDualMove.liuyao.lines[3].relations.huitouke, false);
  assert.equal(dunDualMove.liuyao.lines[1].isStrong, true, '有其他有效同五行/相生动爻时应判定为 isStrong=true');
});

test('策略精度-2：六爻贪生忘克通关、失效忌神减力、用神生合克世与世衰警示', () => {
  // 兑为泽（110110）占考试（exam：用神=父母未/丑土，原神=官鬼巳火1爻，忌神=妻财卯木2爻）
  // 寅月甲戌日（空申酉）：2爻卯木忌神与1爻巳火原神同动且不空不破不退，木生火→火生土，贪生忘克通关！
  const passChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('110110', [1, 2]),
    question: '今年考试能否上岸',
    category: 'exam',
    ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲戌' }
  });
  const evTitles = passChart.liuyao.diagnosis.evidenceChain.map((e) => e.title);
  assert.ok(
    evTitles.some((t) => t.includes('贪生忘克（通关）')),
    `忌神原神同动连续相生应识别贪生忘克通关，实际证据：${evTitles.join(' | ')}`
  );
  assert.ok(
    !evTitles.some((t) => t.includes('忌神发动克用')),
    '已通关之忌神不应再被当作直克忌神扣分'
  );

  // 1) 忌神月破减力：兑为泽（110110）2、3爻动变兑为离（101110），2爻卯木(妻财=父母土的忌神)变丑土（非退非合非回头克），酉月月破
  const weakJishenChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('110110', [2, 3]),
    question: '月破忌神检验',
    category: 'exam',
    ganzhiOverride: { monthBranch: '酉', dayGanZhi: '甲子' }
  });
  const weakTitles = weakJishenChart.liuyao.diagnosis.evidenceChain.map((e) => e.title);
  assert.ok(weakTitles.some((t) => t.includes('失效减力忌神')), `月破忌神应标记失效减力：${weakTitles.join(' | ')}`);

  // 2) 忌神贪合忘克：天火同人（101111 离火宫）4爻午火兄弟（wealth 妻财金的忌神）动化未土六合
  const boundJishenChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('101111', [4]),
    question: '忌神贪合忘克检验',
    category: 'wealth',
    ganzhiOverride: { monthBranch: '巳', dayGanZhi: '甲子' }
  });
  const boundTitles = boundJishenChart.liuyao.diagnosis.evidenceChain.map((e) => e.title);
  assert.ok(boundTitles.some((t) => t.includes('忌神贪合忘克')), `忌神动化合绊应标记忌神贪合忘克：${boundTitles.join(' | ')}`);

  // 验证兑为泽上爻未土持世在丑月月破时触发「世衰难胜用神」
  const shiBrokenChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('110110', []),
    question: '财旺世破检验',
    category: 'wealth',
    ganzhiOverride: { monthBranch: '丑', dayGanZhi: '甲寅' }
  });
  assert.ok(
    shiBrokenChart.liuyao.diagnosis.evidenceChain.some((e) => e.title.includes('世衰难胜用神')),
    '世爻月破时必须提示世衰难胜用神'
  );
});

test('策略精度-3：月破日合、日墓、卦变反吟伏吟、自动归类与代占近久病精准路由', () => {
  // 1. 卦变反吟：坤为地（000000）2、3、5、6 爻动变巽为风（011011）
  const fanyinChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('000000', [2, 3, 5, 6]),
    question: '验证全卦反吟与月破日合',
    category: 'career',
    ganzhiOverride: { monthBranch: '午', dayGanZhi: '甲午' }
  });
  assert.equal(fanyinChart.liuyao.patterns.isGuaFanyin, true);
  assert.ok(
    fanyinChart.liuyao.diagnosis.evidenceChain.some((e) => e.title.includes('卦变反吟')),
    '全卦反吟必须写入证据链'
  );

  // 2. 卦变伏吟：乾为天（111111）2、3、5、6 爻动变震为雷（100100）
  const fuyinChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('111111', [2, 3, 5, 6]),
    question: '验证全卦伏吟',
    category: 'career',
    ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲辰' }
  });
  assert.equal(fuyinChart.liuyao.patterns.isGuaFuyin, true);
  assert.ok(
    fuyinChart.liuyao.diagnosis.evidenceChain.some((e) => e.title.includes('卦变伏吟')),
    '全卦伏吟必须写入证据链'
  );

  // 3. 问题自动归类（未显式传 category 时自动推断，显式传 general 不覆盖）
  assert.equal(inferCategoryFromQuestion('今年投资开店求财前景如何'), 'wealth');
  assert.equal(inferCategoryFromQuestion('考研复试能不能顺利录取'), 'exam');
  const autoCat = divine({ mode: 'liuyao', method: 'manual', lines: [7, 7, 8, 7, 8, 7], question: '今年买房置业合适吗' });
  assert.equal(autoCat.category.id, 'house');
  assert.equal(autoCat.category.autoInferred, true);
  const explicitGeneral = divine({ mode: 'liuyao', method: 'manual', lines: [7, 7, 8, 7, 8, 7], category: 'general', question: '今年买房置业合适吗' });
  assert.equal(explicitGeneral.category.id, 'general');

  // 4. 代占父母 + 近病六冲 vs 占逃仆防误判
  const fatherAcute = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('111111', [4]),
    question: '占父近病',
    category: 'health',
    ganzhiOverride: { monthBranch: '辰', dayGanZhi: '戊申' }
  });
  assert.equal(fatherAcute.liuyao.diagnosis.yongshen.subjectRole, 'parent');
  assert.equal(fatherAcute.liuyao.diagnosis.yongshen.primaryRole, '父母');
  assert.equal(fatherAcute.liuyao.diagnosis.yongshen.illnessDuration, 'acute');
  assert.ok(
    fatherAcute.liuyao.diagnosis.favorableFactors.some((f) => f.includes('近病逢六冲')),
    '近病逢六冲应识别正面速愈征兆'
  );

  const missingServant = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001010', []),
    question: '占逃仆',
    category: 'missing',
    ganzhiOverride: { monthBranch: '辰', dayGanZhi: '丁巳' }
  });
  assert.equal(missingServant.liuyao.diagnosis.yongshen.primaryRole, '妻财', '占逃仆绝不可被误识别为亲属代占');
});

test('策略精度-4：梅花体党用党众寡、变用旺衰修正与周易当位得中正应承乘', () => {
  const mh = divine({
    mode: 'meihua',
    method: 'manual',
    lines: linesFromBinary('111011', [2]),
    datetime: '2025-04-15 10:00:00',
    question: '合作谈判走势'
  });
  assert.ok(mh.meihua.partyBalance, '梅花应输出体党/用党众寡统计');
  assert.equal(
    mh.meihua.partyBalance.tiPartyCount + mh.meihua.partyBalance.yongPartyCount + mh.meihua.partyBalance.controlCount,
    4,
    '四象关系总计数必须为 4'
  );
  assert.equal(typeof mh.meihua.seasonalQi.bianYongIsProsperous, 'boolean');
  assert.ok(
    mh.meihua.diagnosis.evidenceChain.some((e) => e.title.includes('体党/用党众寡')),
    '梅花证据链必须包含体党/用党众寡'
  );
  const mhStr = JSON.stringify(mh.meihua);
  for (const forbidden of ['"liuqin"', '"liushen"', '"shiLine"', '官鬼', '妻财']) {
    assert.ok(!mhStr.includes(forbidden), `梅花严禁混入六爻术语 ${forbidden}`);
  }

  // 周易古筮水火既济（101010? 初阳二阴三阳四阴五阳六阴 = '101010'）：全卦六爻皆当位且正应
  const zy = divine({
    mode: 'zhouyi',
    method: 'manual',
    lines: linesFromBinary('101010', [2]),
    question: '验证既济卦当位得中正应'
  });
  assert.equal(zy.zhouyi.positionAnalysis.length, 6);
  assert.equal(zy.zhouyi.positionAnalysis.every((p) => p.dangwei && p.zhengying), true, '既济卦六爻必须全当位且全正应');
  assert.equal(zy.zhouyi.positionAnalysis[1].dezhong, true, '二爻必须标记得中');
  assert.equal(zy.zhouyi.positionAnalysis[1].chengCheng, '柔乘刚', '既济二爻阴居初九刚阳之上为柔乘刚');
  assert.equal(zy.zhouyi.positionAnalysis[0].chengCheng, '阳临阴', '既济初九阳临六二阴为阳临阴');
  const gou = divine({ mode: 'zhouyi', method: 'manual', lines: linesFromBinary('011111', [1]), question: '姤初六阴承阳' });
  assert.equal(gou.zhouyi.positionAnalysis[0].chengCheng, '阴承阳', '天风姤初六阴居九二刚阳之下为阴承阳');
  assert.ok(
    zy.zhouyi.diagnosis.evidenceChain.some((e) => e.title.includes('主占爻位格局')),
    '周易古筮证据链必须包含当位/得中/正应/承乘格局'
  );
});

test('策略精度-5：公历干支应期锚点、AI提示词完整事实、防过拟合与双向回正闭环', async (t) => {
  // 1. 确定性公历—干支应期锚点与晚子时换日校验
  const zi23Cal = buildCalendarInfo({ datetime: '2024-01-01 23:30:00', useTrueSolarTime: false, dayBoundary: 'zi_23' });
  const anchors = buildTimingCalendarAnchors(zi23Cal);
  assert.ok(anchors);
  assert.equal(anchors.upcomingDays.length, 12);
  assert.equal(anchors.upcomingMonths.length, 12);
  assert.equal(anchors.upcomingDays[0].date, '2024-01-02', 'zi_23 晚子时 23:30 的应期第 0 日应已进入次日 2024-01-02');
  assert.equal(anchors.upcomingDays[0].ganzhi, '乙丑', '应期锚点第 0 日干支必须与排盘日柱乙丑一致');
  const matchYin = matchYingqiToAnchors('寅', anchors);
  assert.ok(matchYin.nextDay && matchYin.nextMonth);

  // 2. 服务端 + 离线统计优化器：3 例中仅 1 例偶发标签（且非全不准）不再猛拉权重；高准确率对偏高权重温和回调
  const oneNoiseCases = [
    { chartId: 'YJ-1', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['用神准确'] },
    { chartId: 'YJ-2', outcome: 'partial', timingMatch: 'exact', feedbackTags: ['忽视空破'] },
    { chartId: 'YJ-3', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['细节精准'] }
  ];
  const noOverfit = computeStatisticalProposal(
    { version: 1, config: DEFAULT_STRATEGY_CONFIG },
    { totalReadings: 3, verifiedCount: 3, accuracyRate: 0.85, timingDistribution: { early: 0, exact: 3, late: 0, missed: 0 }, feedbackTagCounts: [], byCategory: [], byMode: [] },
    oneNoiseCases
  );
  assert.equal(noOverfit.proposedConfig.liuyaoWeights.xunkongPenalty, 1.0, '3 例中仅 1 例非全败偶发标签不应猛拉 xunkongPenalty');

  const highAccRevert = computeStatisticalProposal(
    {
      version: 3,
      config: {
        ...DEFAULT_STRATEGY_CONFIG,
        liuyaoWeights: { ...DEFAULT_STRATEGY_CONFIG.liuyaoWeights, xunkongPenalty: 1.8, movingLineWeight: 1.9 }
      }
    },
    { totalReadings: 6, verifiedCount: 6, accuracyRate: 0.92, timingDistribution: { early: 0, exact: 6, late: 0, missed: 0 }, feedbackTagCounts: [], byCategory: [], byMode: [] },
    [
      { chartId: 'YJ-A1', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['用神准确'] },
      { chartId: 'YJ-A2', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['细节精准'] },
      { chartId: 'YJ-A3', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['应期准确'] },
      { chartId: 'YJ-A4', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['用神准确'] }
    ]
  );
  assert.ok(highAccRevert.proposedConfig.liuyaoWeights.xunkongPenalty < 1.8, '高准确率下偏高 xunkongPenalty 必须温和回正');
  assert.ok(highAccRevert.proposedConfig.liuyaoWeights.movingLineWeight < 1.9, '高准确率下偏高 movingLineWeight 必须温和回正');

  const offlineRevert = computeOfflineStatisticalProposal(
    {
      version: 3,
      config: {
        ...DEFAULT_STRATEGY_CONFIG,
        liuyaoWeights: { ...DEFAULT_STRATEGY_CONFIG.liuyaoWeights, xunkongPenalty: 1.8 }
      }
    },
    { totalReadings: 5, verifiedCount: 5, accuracyRate: 0.9 },
    [
      { chartId: 'YJ-O1', outcome: 'accurate', timingMatch: 'exact', feedbackTags: [] },
      { chartId: 'YJ-O2', outcome: 'accurate', timingMatch: 'exact', feedbackTags: [] }
    ]
  );
  assert.ok(offlineRevert.proposedConfig.liuyaoWeights.xunkongPenalty < 1.8, '离线统计优化器同样应支持高准确率温和回正');

  // 3. 验证 buildDirectReadingMessages 完整保留 relations/tuanzhuan/shensha/timingAnchors 与优化器接收 diagnosisSummary/lastAiReadingExcerpt
  const db = createDatabase(':memory:');
  t.after(() => db.close());

  const chart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001111', [2]),
    question: '测试AI解卦上下文完整度',
    category: 'career',
    datetime: '2026-04-01 10:00:00'
  });
  db.saveReading(chart);
  db.saveInterpretation({
    chartId: chart.chartId,
    role: 'assistant',
    content: '原AI断语核心：二爻官鬼午火发动化亥水回头克，近期晋升阻力偏大。',
    providerName: 'mock',
    model: 'mock-model'
  });
  db.upsertVerification(chart.chartId, {
    outcome: 'inaccurate',
    accuracyScore: 2,
    timingMatch: 'late',
    actualEvent: '次月冲亥之期方获晋升',
    feedbackTags: ['应期偏晚', '忽视空破'],
    userNotes: '应注重出空实破'
  });

  const payload = buildDirectReadingMessages(
    chart,
    {
      version: 2,
      name: '强化空破策略',
      config: {
        ...DEFAULT_STRATEGY_CONFIG,
        liuyaoWeights: { ...DEFAULT_STRATEGY_CONFIG.liuyaoWeights, xunkongPenalty: 1.45, includeShenshaInPrompt: true }
      }
    }
  );
  assert.ok(payload.systemPrompt.includes('真空/假空'), '偏高策略权重须在 systemPrompt 中翻译为明确中文核查指令');
  assert.ok(payload.messages[0].content.includes('timingAnchors'), 'AI 解卦事实 JSON 必须包含 timingAnchors');
  assert.ok(payload.messages[0].content.includes('确定性公历—干支应期对照表'), 'AI 解卦正文必须注入确定性公历应期对照表');
  assert.ok(payload.messages[0].content.includes('"relations"'), 'liuyao.lines 必须保留动变 relations');
  assert.ok(payload.messages[0].content.includes('"tuanzhuan"'), 'hexagrams.ben 必须保留 tuanzhuan');
  assert.ok(payload.messages[0].content.includes('"shensha"'), '开启 includeShenshaInPrompt 时 JSON 必须包含 shensha');

  // 4. 验证优化器发给外部 Mock AI 的 verifiedCases 包含 diagnosisSummary 与 lastAiReadingExcerpt，且离线 divineOffline 对齐
  let capturedOptimizerPayload = null;
  const mockAiServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (req.url.endsWith('/chat/completions')) {
      capturedOptimizerPayload = JSON.parse(body.messages.find((m) => m.role === 'user').content);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              diagnosisMarkdown: '## 优化诊断\n已读取原断语与病历',
              proposedPatch: { liuyaoWeights: { xunkongPenalty: 1.35 } },
              changeSummary: '上调旬空警示',
              rationale: '结合原断语校准',
              targetedIssues: ['应期偏晚'],
              evidenceChartIds: [chart.chartId]
            })
          }
        }]
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => mockAiServer.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    mockAiServer.closeAllConnections?.();
    return new Promise((resolve) => mockAiServer.close(resolve));
  });
  const mockPort = mockAiServer.address().port;

  db.upsertAiConfig({
    name: 'mock-opt',
    provider: 'custom',
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${mockPort}/v1`,
    apiKey: 'sk-test',
    model: 'mock-model',
    isActive: true
  });

  const optRes = await runStrategyOptimization(db, { preferAi: true, apply: false });
  assert.equal(optRes.ok, true);
  assert.equal(optRes.analyzerMode, 'ai');
  assert.ok(capturedOptimizerPayload?.verifiedCases?.[0]?.diagnosisSummary?.length > 10, '发往 AI 优化器的案例必须含 diagnosisSummary');
  assert.ok(capturedOptimizerPayload?.verifiedCases?.[0]?.lastAiReadingExcerpt?.includes('原AI断语核心'), '发往 AI 优化器的案例必须含 lastAiReadingExcerpt');

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url || '');
    if (u.startsWith('./data/')) {
      const jsonStr = readFileSync(new URL(`../src/${u.slice(2)}`, import.meta.url), 'utf8');
      return new Response(jsonStr, { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url, init);
  };
  t.after(() => { globalThis.fetch = origFetch; });

  let shenOfflineDatetime = '2026-08-12 10:00:00';
  for (let d = 10; d <= 25; d++) {
    const dtStr = `2026-08-${d} 10:00:00`;
    const cal = buildCalendarInfo({ datetime: dtStr });
    if (cal.monthBranch === '申' && !['寅', '卯', '巳', '午'].includes(cal.dayBranch)) {
      shenOfflineDatetime = dtStr;
      break;
    }
  }
  const serverShenChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001111', [2]),
    question: '服务端申月休囚验证',
    datetime: shenOfflineDatetime
  });
  const offlineChart = await divineOffline({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001111', [2]),
    question: '离线验证自生自扶与应期表',
    datetime: shenOfflineDatetime
  });
  assert.ok(offlineChart.aiPrompt.includes('确定性公历—干支应期对照表'), '离线 aiPrompt 同样必须含确定性公历—干支应期对照表');
  assert.equal(offlineChart.category.id, 'general');
  assert.equal(serverShenChart.liuyao.lines[1].isStrong, false, '服务端申月无援独动爻不得自生自扶');
  assert.equal(offlineChart.liuyao.lines[1].isStrong, false, '离线引擎申月无援独动爻同样不得自生自扶');

  const app = createAppServer({ dbPath: ':memory:' });
  t.after(() => new Promise((resolve) => app.close(resolve)));
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const divRes = await fetch(`http://127.0.0.1:${app.address().port}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 7, 8, 7, 8, 7],
      question: '占父近病',
      category: 'health',
      illnessDuration: 'acute'
    })
  });
  assert.equal(divRes.status, 200);
  const divJson = await divRes.json();
  assert.equal(divJson.liuyao.diagnosis.yongshen.subjectRole, 'parent');
  assert.equal(divJson.liuyao.diagnosis.yongshen.illnessDuration, 'acute');
});

test('策略精度-6：新增5类用神、确定性分类防撞、全类代占、自定义分类、梅花回正与Skill同步校验', async (t) => {
  // 1. 补齐全部 15 类用神配置（含 relationship / cooperation / document / fertility / competition）
  const meta = getMeta();
  const catIds = new Set(meta.categories.map((c) => c.id));
  for (const id of ['relationship', 'cooperation', 'document', 'fertility', 'competition']) {
    assert.ok(catIds.has(id), `yongshen-categories.json 必须包含分类 ${id}`);
  }
  assert.ok(meta.feedbackTagsByMode?.meihua?.includes('体用准确'), 'meta 应透传分流派验卦标签');
  assert.ok(meta.feedbackTagGuide?.['用神准确'], 'meta 应透传验卦标签释义');
  assert.ok(meta.customYongshenOptions?.length >= 7, 'meta 应透传自定义主用神选项');

  const docChart = divine({ mode: 'liuyao', method: 'manual', lines: [7, 7, 8, 7, 8, 7], category: 'document', question: '签合同审批能否顺利' });
  assert.equal(docChart.category.id, 'document');
  assert.equal(docChart.category.name, '文书/签约/审批');
  assert.equal(docChart.liuyao.diagnosis.yongshen.primaryRole, '父母');

  const fertChart = divine({ mode: 'liuyao', method: 'manual', lines: [7, 7, 8, 7, 8, 7], category: 'fertility', question: '今年备孕是否顺利' });
  assert.equal(fertChart.category.id, 'fertility');
  assert.equal(fertChart.liuyao.diagnosis.yongshen.primaryRole, '子孙');

  const compChart = divine({ mode: 'liuyao', method: 'manual', lines: [7, 7, 8, 7, 8, 7], category: 'competition', question: '本次竞标胜算如何' });
  assert.equal(compChart.category.id, 'competition');
  assert.equal(compChart.liuyao.diagnosis.yongshen.primaryPosition, compChart.liuyao.shiLine);
  assert.ok(compChart.liuyao.diagnosis.summary.includes('世爻('), '竞赛类默认以世爻为主用神');

  // 2. 确定性分类防跨类误撞与一事一问清晰度检查（服务端与离线端同源）
  const maleRel = classifyQuestion('男占恋爱复合走势');
  assert.equal(maleRel.categoryId, 'marriage_male');
  assert.equal(inspectQuestionClarity('男占恋爱复合走势').hasMultipleTopics, false, '男占恋爱不应触发与通用感情的假多事项冲突');

  const maleRelDual = classifyQuestion('男占感情走势与婚姻');
  assert.equal(maleRelDual.categoryId, 'marriage_male');
  assert.equal(maleRelDual.confidence, 'high');
  assert.equal(inspectQuestionClarity('男占感情走势与婚姻').hasMultipleTopics, false);

  for (const q of ['老婆发烧了', '男朋友最近生病住院了']) {
    const res = classifyQuestion(q);
    assert.equal(res.categoryId, 'health', `${q} 应识别为健康/疾病`);
    assert.equal(res.confidence, 'high');
    assert.equal(inspectQuestionClarity(q).hasMultipleTopics, false, `${q} 不应误报多事项`);
    const offRes = classifyQuestionOffline(q);
    assert.equal(offRes.categoryId, 'health');
    assert.equal(inspectQuestionClarityOffline(q).hasMultipleTopics, false);
  }
  assert.equal(inspectQuestionClarity('与朋友合伙开展新项目，近期求财收益与风险如何？').hasMultipleTopics, false);
  assert.equal(inspectQuestionClarityOffline('与朋友合伙开展新项目，近期求财收益与风险如何？').hasMultipleTopics, false);

  const coopChart = divine({ mode: 'liuyao', method: 'manual', lines: [8, 7, 7, 7, 8, 7], category: 'cooperation', ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' } });
  const coopTitles = coopChart.liuyao.diagnosis.evidenceChain.map((e) => e.title);
  assert.ok(coopTitles.includes('世应主客关系'), '应爻为主用神时应保留世应主客关系证据');
  assert.ok(!coopTitles.some((title) => title.startsWith('用神克冲世爻') || title.startsWith('用神生合世爻')), '应爻为主用神时不应重复生成用神生克世爻证据');

  const childExam = classifyQuestion('替孩子问今年高考成绩');
  assert.equal(childExam.categoryId, 'exam');
  assert.equal(classifyQuestionOffline('替孩子问今年高考成绩').categoryId, 'exam');
  assert.equal(inspectQuestionClarity('帮我算一卦').isTooVague, true);
  assert.equal(inspectQuestionClarityOffline('顺便问问买房和跳槽').hasMultipleTopics, true);

  // 3. 扩展全分类显式代占自动识别（保护逃仆与普通合伙不误触发）
  const proxyExam = divine({ mode: 'liuyao', method: 'manual', lines: [7, 7, 8, 7, 8, 7], question: '替孩子问今年高考成绩' });
  assert.equal(proxyExam.category.id, 'exam');
  assert.equal(proxyExam.liuyao.diagnosis.yongshen.subjectRole, 'child');
  assert.equal(proxyExam.liuyao.diagnosis.yongshen.primaryRole, '子孙');

  const normalPartner = divine({ mode: 'liuyao', method: 'manual', lines: [7, 7, 8, 7, 8, 7], question: '与朋友合伙求财收益如何' });
  assert.equal(normalPartner.liuyao.diagnosis.yongshen.subjectRole, 'self', '与朋友合伙求财属自占合作，不应误判为代占兄弟');

  // 4. 自定义分类与自定义主用神
  const customChart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: [7, 7, 8, 7, 8, 7],
    question: '申诉复议结果如何',
    category: 'custom',
    customCategoryName: '行政申诉',
    customPrimaryYongshen: '父母'
  });
  assert.equal(customChart.category.id, 'custom');
  assert.equal(customChart.category.name, '自定义：行政申诉');
  assert.equal(customChart.liuyao.diagnosis.yongshen.primaryRole, '父母');

  // 5. 梅花高准确率对称回正
  const mhRevert = computeStatisticalProposal(
    {
      version: 4,
      config: {
        ...DEFAULT_STRATEGY_CONFIG,
        meihuaWeights: { ...DEFAULT_STRATEGY_CONFIG.meihuaWeights, outcomeWeight: 2.2, seasonalQiWeight: 1.8, processWeight: 1.6 }
      }
    },
    { totalReadings: 6, verifiedCount: 6, accuracyRate: 0.9, timingDistribution: { early: 0, exact: 6, late: 0, missed: 0 }, feedbackTagCounts: [], byCategory: [], byMode: [{ mode: 'meihua', verified: 6, accuracyRate: 0.9 }] },
    [
      { chartId: 'MH-1', mode: 'meihua', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['体用准确'] },
      { chartId: 'MH-2', mode: 'meihua', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['类象精准'] },
      { chartId: 'MH-3', mode: 'meihua', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['体用准确'] },
      { chartId: 'MH-4', mode: 'meihua', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['细节精准'] }
    ]
  );
  assert.ok(mhRevert.proposedConfig.meihuaWeights.outcomeWeight < 2.2, '高准确率下偏高梅花结局权重应温和回正');
  assert.ok(mhRevert.proposedConfig.meihuaWeights.seasonalQiWeight < 1.8, '高准确率下偏高梅花卦气权重应温和回正');
  assert.ok(mhRevert.proposedConfig.meihuaWeights.processWeight < 1.6, '高准确率下偏高梅花互卦权重应温和回正');

  const mhOfflineRevert = computeOfflineStatisticalProposal(
    {
      version: 4,
      config: {
        ...DEFAULT_STRATEGY_CONFIG,
        meihuaWeights: { ...DEFAULT_STRATEGY_CONFIG.meihuaWeights, outcomeWeight: 2.2, seasonalQiWeight: 1.8, processWeight: 1.6 },
        liuyaoWeights: { ...DEFAULT_STRATEGY_CONFIG.liuyaoWeights, shiYingWeight: 1.5 }
      }
    },
    { totalReadings: 6, verifiedCount: 6, accuracyRate: 0.9 },
    [
      { chartId: 'MH-1', mode: 'meihua', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['体用准确'] },
      { chartId: 'MH-2', mode: 'meihua', outcome: 'accurate', timingMatch: 'exact', feedbackTags: ['类象精准'] }
    ]
  );
  assert.ok(mhOfflineRevert.proposedConfig.meihuaWeights.outcomeWeight < 2.2);
  assert.ok(mhOfflineRevert.proposedConfig.liuyaoWeights.shiYingWeight < 1.5);

  const localStoreSrc = readFileSync(new URL('../web/local-store.js', import.meta.url), 'utf8');
  assert.ok(localStoreSrc.includes('体用准确') && localStoreSrc.includes('象辞切事'), 'web/local-store.js POSITIVE_ONLY_TAGS 应包含梅花与周易正向标签');

  // 6. POST /api/classify 接口验证
  const app = createAppServer({ dbPath: ':memory:' });
  t.after(() => new Promise((resolve) => app.close(resolve)));
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const clsRes = await fetch(`http://127.0.0.1:${app.address().port}/api/classify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: '本次竞标项目胜算如何' })
  });
  assert.equal(clsRes.status, 200);
  const clsJson = await clsRes.json();
  assert.equal(clsJson.classification.categoryId, 'competition');
  assert.equal(clsJson.clarity.needsClarification, false);

  // 7. 便携 Skill 包与 src 核心源码一致性校验
  for (const rel of ['data/yongshen-categories.json', 'core/divine.mjs', 'core/liuyao.mjs', 'ai/optimizer.mjs', 'ai/strategy-schema.mjs']) {
    const srcText = readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
    const distText = readFileSync(new URL(`../dist/yijing-divination-skill/scripts/core/${rel}`, import.meta.url), 'utf8');
    assert.equal(distText, srcText, `便携 Skill 包文件 ${rel} 必须与 src/${rel} 严格同源`);
  }
});
