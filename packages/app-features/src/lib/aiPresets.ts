import { AI_PROVIDER_PRESET_DEFINITIONS, type AiProvider } from '@yijing/contracts';
import type { ChartResult } from '@yijing/core';

/** AI 服务商预设项定义。 */
export interface AiProviderPreset {
  provider: AiProvider;
  label: string;
  defaultBaseUrl: string;
  defaultModel: string;
  defaultContextWindow: number;
  requiresApiKey: boolean;
  description: string;
}

/** 内置主流大模型与离线本地引擎预设清单（由 `@yijing/contracts` 单一事实源映射，保持 UI 字段形状与中文文案）。 */
export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = AI_PROVIDER_PRESET_DEFINITIONS.map((def) => ({
  provider: def.id,
  label: def.label,
  defaultBaseUrl: def.baseUrl,
  defaultModel: def.defaultModel,
  defaultContextWindow: def.defaultContextWindow,
  requiresApiKey: def.requiresApiKey,
  description: def.uiDescription
}));

/**
 * 基于 `@yijing/core` 确定性诊断引擎生成纯本地离线解卦报告（零幻觉、严格三派隔离）。
 *
 * @param chart 完整排盘结果对象
 * @param followUpQuestion 可选同盘追问问题
 * @returns 结构化 Markdown 解卦文本
 */
export function buildLocalRuleInterpretation(chart: ChartResult, followUpQuestion?: string): string {
  const engine =
    chart.mode === 'liuyao'
      ? chart.liuyao!
      : chart.mode === 'meihua'
        ? chart.meihua!
        : chart.zhouyi!;
  const diag = engine.diagnosis;

  if (followUpQuestion) {
    const evidenceLines = diag.evidenceChain
      .slice(0, 4)
      .map((item, idx) => `${idx + 1}. **${item.title}**：${item.detail}（${item.source}）`)
      .join('\n');

    return [
      `### 同盘追问研判（原盘锁定：\`${chart.chartId}\`）`,
      `> 追问焦点：${followUpQuestion}`,
      '',
      `依古礼「一事不二占」，以下完全基于原盘《${chart.hexagrams.ben.fullName}》${chart.hexagrams.bian ? `之《${chart.hexagrams.bian.fullName}》` : '（六静卦）'}展开：`,
      '',
      `**核心走向**：${diag.trend}`,
      diag.summary,
      '',
      '#### 关键盘面证据复核',
      evidenceLines,
      '',
      `> ${diag.decisionBoundary}`
    ].join('\n');
  }

  const evidenceSection = diag.evidenceChain
    .map((item, idx) => `${idx + 1}. **${item.title}**：${item.detail}（出处：${item.source}）`)
    .join('\n');

  const citationsSection = diag.classicalCitations
    .map((cite) => `> 「${cite.text}」—— ${cite.source}`)
    .join('\n');

  let timingBlock = '';
  if (chart.mode === 'liuyao' && chart.liuyao) {
    const candidates = chart.liuyao.diagnosis.yingqiCandidates;
    timingBlock =
      candidates.length > 0
        ? candidates.map((y) => `- **${y.branch}（${y.timingRule}）**：${y.explanation}`).join('\n')
        : '- 依用神旺衰与现实事体自然周期观察值临冲合之日。';
  } else if (chart.mode === 'meihua' && chart.meihua) {
    const yq = chart.meihua.yingqi;
    timingBlock = `- 先天基准数 **${yq.baseXiantianSum}**（急：${yq.paceAdjustments.fast.value} / 常：${yq.paceAdjustments.normal.value} / 缓：${yq.paceAdjustments.slow.value}）\n- ${yq.elementTiming}`;
  } else if (chart.mode === 'zhouyi' && chart.zhouyi) {
    timingBlock = `- 变占法则：**${chart.zhouyi.ruleName}**（「${chart.zhouyi.ruleQuote}」），应顺应时位进退之节。`;
  }

  return [
    `### ① 卦象总览与定性主线`,
    `**${diag.trend}**`,
    '',
    diag.summary,
    '',
    `### ② 逐层理法证据链`,
    evidenceSection,
    '',
    `### ③ 典籍原典依据`,
    citationsSection || `> 本卦《${chart.hexagrams.ben.fullName}》：${chart.hexagrams.ben.guaci}`,
    '',
    `### ④ 应期窗口与观察信号`,
    timingBlock,
    '',
    `### ⑤ 审慎边界提示`,
    diag.decisionBoundary
  ].join('\n');
}
