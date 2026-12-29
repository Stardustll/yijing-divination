import { describe, expect, it } from 'vitest';
import {
  AI_CONTEXT_WINDOW_MAX,
  AI_CONTEXT_WINDOW_MIN,
  AI_PROVIDER_PRESET_DEFINITIONS,
  AiProviderSchema,
  ReasoningEffortSchema,
  type AiProviderPresetDefinition
} from '../src/index.js';

describe('@yijing/contracts AI provider presets single source', () => {
  it('covers every AiProvider exactly once with valid window and reasoning effort', () => {
    const ids = AI_PROVIDER_PRESET_DEFINITIONS.map((preset) => preset.id);
    expect(ids).toEqual([...AiProviderSchema.options]);
    expect(new Set(ids).size).toBe(ids.length);

    for (const preset of AI_PROVIDER_PRESET_DEFINITIONS) {
      expect(preset.baseUrl.length >= 0).toBe(true);
      expect(preset.defaultContextWindow).toBeGreaterThanOrEqual(AI_CONTEXT_WINDOW_MIN);
      expect(preset.defaultContextWindow).toBeLessThanOrEqual(AI_CONTEXT_WINDOW_MAX);
      expect(ReasoningEffortSchema.safeParse(preset.defaultReasoningEffort).success).toBe(true);
      expect(preset.defaultModel.trim().length).toBeGreaterThan(0);
      expect(preset.name.trim().length).toBeGreaterThan(0);
      expect(preset.label.trim().length).toBeGreaterThan(0);
      expect(preset.description.trim().length).toBeGreaterThan(0);
      expect(preset.uiDescription.trim().length).toBeGreaterThan(0);
    }
  });

  it('pins the canonical modern defaults for all 10 providers', () => {
    const expected: Record<string, Pick<AiProviderPresetDefinition, 'defaultModel' | 'defaultContextWindow' | 'baseUrl'>> = {
      deepseek: { defaultModel: 'deepseek-flash', defaultContextWindow: 1048576, baseUrl: 'https://api.deepseek.com/v1' },
      openai: { defaultModel: 'gpt-5', defaultContextWindow: 1048576, baseUrl: 'https://api.openai.com/v1' },
      gemini: { defaultModel: 'gemini-2.5-pro', defaultContextWindow: 1048576, baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
      anthropic: { defaultModel: 'claude-sonnet-4-5', defaultContextWindow: 1048576, baseUrl: 'https://api.anthropic.com' },
      qwen: { defaultModel: 'qwen3-max', defaultContextWindow: 1048576, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      zhipu: { defaultModel: 'glm-4.5', defaultContextWindow: 131072, baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
      kimi: { defaultModel: 'kimi-k2', defaultContextWindow: 262144, baseUrl: 'https://api.moonshot.cn/v1' },
      ollama: { defaultModel: 'qwen3:14b', defaultContextWindow: 65536, baseUrl: 'http://127.0.0.1:11434/v1' },
      custom: { defaultModel: 'default', defaultContextWindow: 1048576, baseUrl: 'http://127.0.0.1:8000/v1' },
      'local-rule': { defaultModel: 'classical-rule-engine', defaultContextWindow: 1048576, baseUrl: '' }
    };

    for (const [id, canonical] of Object.entries(expected)) {
      const preset = AI_PROVIDER_PRESET_DEFINITIONS.find((item) => item.id === id);
      expect(preset).toBeDefined();
      expect(preset!.defaultModel).toBe(canonical.defaultModel);
      expect(preset!.defaultContextWindow).toBe(canonical.defaultContextWindow);
      expect(preset!.baseUrl).toBe(canonical.baseUrl);
    }
  });

  it('exposes recommended models including the default model', () => {
    for (const preset of AI_PROVIDER_PRESET_DEFINITIONS) {
      if (preset.recommendedModels.length > 0) {
        expect(preset.recommendedModels).toContain(preset.defaultModel);
      }
    }
  });
});
