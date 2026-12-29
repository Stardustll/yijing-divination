/** @vitest-environment node */
import { AI_PROVIDER_PRESET_DEFINITIONS } from '@yijing/contracts';
import { divine, MEIHUA_FORBIDDEN_TERMS } from '@yijing/core';
import { describe, expect, it } from 'vitest';
import { AI_PROVIDER_PRESETS, buildLocalRuleInterpretation } from '../src/lib/aiPresets';

describe('batch2 presets single source of truth', () => {
  it('AI_PROVIDER_PRESETS 与 @yijing/contracts 预设定义逐项一致且无遗漏', () => {
    expect(AI_PROVIDER_PRESETS).toEqual(
      AI_PROVIDER_PRESET_DEFINITIONS.map((def) => ({
        provider: def.id,
        label: def.label,
        defaultBaseUrl: def.baseUrl,
        defaultModel: def.defaultModel,
        defaultContextWindow: def.defaultContextWindow,
        requiresApiKey: def.requiresApiKey,
        description: def.uiDescription
      }))
    );

    const providerIds = AI_PROVIDER_PRESETS.map((preset) => preset.provider);
    expect(new Set(providerIds).size).toBe(providerIds.length);
    for (const preset of AI_PROVIDER_PRESETS) {
      expect(preset.defaultModel.length).toBeGreaterThan(0);
      expect(preset.defaultContextWindow).toBeGreaterThan(0);
      expect(preset.label.length).toBeGreaterThan(0);
    }
  });

  it('buildLocalRuleInterpretation 输出稳定、结构完整，且梅花/古筮 10 词零命中', () => {
    const meihua = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 8],
      question: '本地规则解读稳定性',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const first = buildLocalRuleInterpretation(meihua);
    const second = buildLocalRuleInterpretation(meihua);
    expect(first).toBe(second);
    expect(first).toContain('### ① 卦象总览与定性主线');
    expect(first).toContain('### ⑤ 审慎边界提示');
    expect(first).toContain(`本卦《${meihua.hexagrams.ben.fullName}》`);
    for (const term of MEIHUA_FORBIDDEN_TERMS) {
      expect(first.includes(term), `local rule meihua 含禁用词「${term}」`).toBe(false);
    }

    const followUp = buildLocalRuleInterpretation(meihua, '具体风险点在哪里？');
    expect(followUp).toBe(buildLocalRuleInterpretation(meihua, '具体风险点在哪里？'));
    expect(followUp).toContain('### 同盘追问研判（原盘锁定：');
    expect(followUp).toContain(meihua.chartId);
    expect(followUp).toContain('具体风险点在哪里？');
    for (const term of MEIHUA_FORBIDDEN_TERMS) {
      expect(followUp.includes(term), `local rule follow-up 含禁用词「${term}」`).toBe(false);
    }

    const zhouyi = divine({
      mode: 'zhouyi',
      method: 'coins',
      seed: 'local-rule-zhouyi-seed',
      question: '本地规则古筮稳定性',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const zhouyiText = buildLocalRuleInterpretation(zhouyi);
    expect(zhouyiText).toContain('### ④ 应期窗口与观察信号');
    for (const term of MEIHUA_FORBIDDEN_TERMS) {
      expect(zhouyiText.includes(term), `local rule zhouyi 含禁用词「${term}」`).toBe(false);
    }
  });
});
