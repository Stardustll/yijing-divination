import { AI_PROVIDER_PRESET_DEFINITIONS, type AiProvider } from '@yijing/contracts';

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

/** 内置主流大模型预设清单（由 `@yijing/contracts` 单一事实源映射，保持 UI 字段形状与中文文案）。 */
export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = AI_PROVIDER_PRESET_DEFINITIONS.map((def) => ({
  provider: def.id,
  label: def.label,
  defaultBaseUrl: def.baseUrl,
  defaultModel: def.defaultModel,
  defaultContextWindow: def.defaultContextWindow,
  requiresApiKey: def.requiresApiKey,
  description: def.uiDescription
}));
