import { describe, expect, it } from 'vitest';
import { AI_PROVIDER_PRESET_DEFINITIONS } from '@yijing/contracts';
import {
  CONTEXT_WINDOW_PRESETS,
  normalizeAiRuntimeConfig,
  PROVIDER_PRESETS,
  REASONING_EFFORT_PRESETS
} from '../src/index.js';

describe('@yijing/ai provider presets consistency with @yijing/contracts', () => {
  it('derives PROVIDER_PRESETS one-to-one from the contracts source', () => {
    expect(Object.keys(PROVIDER_PRESETS)).toEqual(AI_PROVIDER_PRESET_DEFINITIONS.map((def) => def.id));
    expect(Object.keys(PROVIDER_PRESETS)).toHaveLength(AI_PROVIDER_PRESET_DEFINITIONS.length);

    for (const def of AI_PROVIDER_PRESET_DEFINITIONS) {
      const preset = PROVIDER_PRESETS[def.id];
      expect(preset).toEqual({
        id: def.id,
        name: def.name,
        protocol: def.protocol,
        baseUrl: def.baseUrl,
        defaultModel: def.defaultModel,
        recommendedModels: [...def.recommendedModels],
        defaultContextWindow: def.defaultContextWindow,
        defaultReasoningEffort: def.defaultReasoningEffort,
        requiresApiKey: def.requiresApiKey,
        description: def.description
      });
    }
  });

  it('normalizes provider defaults from the shared presets', () => {
    for (const def of AI_PROVIDER_PRESET_DEFINITIONS) {
      const cfg = normalizeAiRuntimeConfig({ provider: def.id });
      expect(cfg.baseUrl).toBe(def.baseUrl);
      expect(cfg.model).toBe(def.defaultModel);
      expect(cfg.contextWindow).toBe(def.defaultContextWindow);
      expect(cfg.reasoningEffort).toBe(def.defaultReasoningEffort);
      expect(cfg.protocol).toBe(def.protocol);
    }
  });

  it('keeps public preset collections exported', () => {
    expect(CONTEXT_WINDOW_PRESETS.length).toBeGreaterThan(0);
    expect(REASONING_EFFORT_PRESETS.length).toBeGreaterThan(0);
  });
});
