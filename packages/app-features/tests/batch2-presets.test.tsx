/** @vitest-environment node */
import { AI_PROVIDER_PRESET_DEFINITIONS } from '@yijing/contracts';
import { describe, expect, it } from 'vitest';
import { AI_PROVIDER_PRESETS } from '../src/lib/aiPresets';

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
});
