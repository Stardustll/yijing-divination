import type { ChartResult } from '@yijing/core';
import { MEIHUA_FORBIDDEN_TERM_PATTERN } from '@yijing/contracts';
import type { AiInterpretationRecord, VerificationRecord } from '@yijing/contracts';
import { OUTCOME_META, SCHOOL_LABELS, TIMING_MATCH_LABELS } from './labels';

/** 生成完整 Markdown 解卦报告的输入参数。 */
export interface MarkdownReportParams {
  chart: ChartResult;
  interpretations: AiInterpretationRecord[];
  verification: VerificationRecord | null;
  /** 会话级深度推理留档（assistant 回合键 → 推理文本），键为 `clientUid ?? String(id)`。 */
  reasoningByTurn?: ReadonlyMap<string, string>;
}

/**
 * 校验程序生成的排盘结构文本（卦名/门类/理法主线/排盘明细）是否符合三派术语隔离红线：
 * 梅花、周易流派内容严禁混入六爻禁用术语（纳甲/世应/六亲/六神/用神/忌神/三合/伏神/旬空/月破）。
 * 用户输入的占问、AI 自由对话、推理过程与验卦笔记不在此校验范围内。
 * @param mode 流派标识
 * @param source 文本来源说明（用于报错定位）
 * @param text 待校验文本
 */
function assertSchoolIsolatedText(mode: ChartResult['mode'], source: string, text: string): void {
  if (mode === 'liuyao') return;
  const match = MEIHUA_FORBIDDEN_TERM_PATTERN.exec(text);
  if (match) {
    throw new Error(`Markdown 报告三派术语隔离红线：${source} 混入六爻禁用术语「${match[0]}」`);
  }
}

/**
 * 生成「排盘 + AI 解卦」完整 Markdown 报告：涵盖卦名/干支/门类/占问、排盘明细、
 * 理法摘要、全部 AI 解卦与多轮追问记录（含会话内留档的深度推理过程）及验卦结果。
 * @param params 卦盘、AI 回合、验卦结果与推理留档
 * @returns 完整 Markdown 报告文本
 */
export function buildMarkdownReport(params: MarkdownReportParams): string {
  const { chart, interpretations, verification, reasoningByTurn } = params;
  const sections: string[] = [];

  sections.push(`# ${chart.hexagrams.ben.fullName} · AI 解卦报告`);
  assertSchoolIsolatedText(
    chart.mode,
    '报告头部',
    `${chart.hexagrams.ben.fullName}\n${chart.category.customName || chart.category.name}`
  );
  sections.push(
    [
      `- 流派：${SCHOOL_LABELS[chart.mode]}`,
      `- 占问：${chart.question || '（常规卦理示范）'}`,
      `- 门类：${chart.category.customName || chart.category.name}`,
      `- 原盘编号：\`${chart.chartId}\``,
      `- 干支：${chart.calendar.pillars.year.ganzhi}年 ${chart.calendar.pillars.month.ganzhi}月 ${chart.calendar.pillars.day.ganzhi}日 ${chart.calendar.pillars.hour.ganzhi}时`,
      `- 节气：${chart.calendar.solarTerm.current}｜农历：${chart.calendar.lunar.display}`,
      `- 策略版本：v${chart.strategy.version}`
    ].join('\n')
  );

  const diagnosis =
    chart.mode === 'liuyao'
      ? chart.liuyao!.diagnosis
      : chart.mode === 'meihua'
        ? chart.meihua!.diagnosis
        : chart.zhouyi!.diagnosis;
  assertSchoolIsolatedText(chart.mode, '理法主线', `${diagnosis.trend}\n${diagnosis.summary}`);
  sections.push(['## 理法主线', diagnosis.trend, diagnosis.summary].join('\n\n'));

  const structuralTextChart = chart.question
    ? chart.textChart.replaceAll(chart.question, '')
    : chart.textChart;
  assertSchoolIsolatedText(chart.mode, '排盘明细', structuralTextChart);
  sections.push(['## 排盘明细', '```', chart.textChart, '```'].join('\n'));

  // AI 自由对话、推理过程与验卦笔记为用户/模型生成内容，不参与程序隔离校验（避免正常导出被意外阻断）
  if (interpretations.length > 0) {
    const blocks = interpretations.map((turn, idx) => {
      const reasoning = reasoningByTurn?.get(turn.clientUid ?? String(turn.id));
      const head =
        turn.role === 'user'
          ? `### 第 ${idx + 1} 轮 · 同盘追问`
          : `### 第 ${idx + 1} 轮 · AI 解卦（${turn.providerName} · ${turn.model}）`;
      return [head, reasoning ? `> 深度推理过程\n>\n> ${reasoning.replace(/\n/g, '\n> ')}` : null, turn.content]
        .filter(Boolean)
        .join('\n\n');
    });
    sections.push(['## AI 解卦与同盘追问记录', ...blocks].join('\n\n'));
  }

  if (verification) {
    sections.push(
      [
        '## 验卦结果',
        [
          `- 应验结论：${OUTCOME_META[verification.outcome].label}`,
          `- 准确度评分：${verification.accuracyScore ?? '未评'} / 5`,
          `- 应期吻合：${TIMING_MATCH_LABELS[verification.timingMatch]}`,
          verification.feedbackTags.length > 0 ? `- 反馈标签：${verification.feedbackTags.join('、')}` : null,
          verification.actualEvent ? `- 实际发生：${verification.actualEvent}` : null,
          verification.userNotes ? `- 复盘笔记：${verification.userNotes}` : null
        ]
          .filter(Boolean)
          .join('\n')
      ].join('\n\n')
    );
  }

  sections.push('---\n易道卷宗 · 正统三派理法隔离排盘');
  return sections.join('\n\n');
}
