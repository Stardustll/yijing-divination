import type { AiProvider } from '@yijing/contracts';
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

/** 内置主流大模型与离线本地引擎预设清单。 */
export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    provider: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-reasoner',
    defaultContextWindow: 131072,
    requiresApiKey: true,
    description: '支持深度推理与中文古籍语义分析'
  },
  {
    provider: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    defaultContextWindow: 128000,
    requiresApiKey: true,
    description: 'OpenAI 官方接口（兼容推理强度参数）'
  },
  {
    provider: 'gemini',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-pro',
    defaultContextWindow: 1048576,
    requiresApiKey: true,
    description: '超长上下文窗口，适合连续多轮典籍追问'
  },
  {
    provider: 'anthropic',
    label: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    defaultContextWindow: 200000,
    requiresApiKey: true,
    description: '结构化思辨严谨，古文引证稳定'
  },
  {
    provider: 'qwen',
    label: '通义千问 Qwen',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    defaultContextWindow: 131072,
    requiresApiKey: true,
    description: '阿里云 DashScope OpenAI 兼容协议'
  },
  {
    provider: 'zhipu',
    label: '智谱 GLM',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    defaultContextWindow: 128000,
    requiresApiKey: true,
    description: '智谱清言开放接口'
  },
  {
    provider: 'kimi',
    label: 'Moonshot Kimi',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-128k',
    defaultContextWindow: 131072,
    requiresApiKey: true,
    description: '月之暗面长文本模型'
  },
  {
    provider: 'ollama',
    label: 'Ollama（本地模型）',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:14b',
    defaultContextWindow: 32768,
    requiresApiKey: false,
    description: '本机私有化部署，免联网零外泄'
  },
  {
    provider: 'custom',
    label: '自定义 OpenAI 兼容',
    defaultBaseUrl: '',
    defaultModel: '',
    defaultContextWindow: 65536,
    requiresApiKey: true,
    description: '任意 OpenAI Chat Completions 兼容端点'
  },
  {
    provider: 'local-rule',
    label: '本地古典理法引擎（纯离线）',
    defaultBaseUrl: '',
    defaultModel: 'yijing-classical-engine-v2',
    defaultContextWindow: 32768,
    requiresApiKey: false,
    description: '纯本地确定性古籍理法解读，无需外部 API Key'
  }
];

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
