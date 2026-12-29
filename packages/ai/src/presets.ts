/**
 * Modern AI provider presets, context-window budget scaling, reasoning-effort profiles, and secret sanitizers.
 */
import {
 AI_CONTEXT_WINDOW_MAX,
 AI_CONTEXT_WINDOW_MIN,
 AI_PROVIDER_PRESET_DEFINITIONS,
 type AiProvider,
 type AiProviderProtocol,
 type AiSource,
 type ReasoningEffort
} from '@yijing/contracts';

export type AiProtocol = AiProviderProtocol;

export interface ProviderPreset {
  id: AiProvider;
  name: string;
  protocol: AiProtocol;
  baseUrl: string;
  defaultModel: string;
  recommendedModels: string[];
  defaultContextWindow: number;
  defaultReasoningEffort: ReasoningEffort;
  requiresApiKey: boolean;
  description: string;
}

export interface ContextWindowPreset {
  id: string;
  label: string;
  tokens: number;
  note: string;
}

export interface ReasoningEffortPreset {
  id: ReasoningEffort;
  label: ReasoningEffort;
  note: string;
}

export interface AiRuntimeConfigInput {
  id?: number | null;
  name?: string;
  provider?: AiProvider | string;
  protocol?: AiProtocol;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  contextWindow?: number | string | null;
  reasoningEffort?: ReasoningEffort | string | null;
  isActive?: boolean;
  isGlobal?: boolean;
  isManaged?: boolean;
  source?: AiSource;
}

export interface AiRuntimeConfig {
  id: number | null;
  name: string;
  provider: AiProvider;
  protocol: AiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  contextWindow: number;
  reasoningEffort: ReasoningEffort;
  isActive: boolean;
  isGlobal: boolean;
  isManaged: boolean;
  source: AiSource;
}

export interface ContextBudget {
  contextWindow: number;
  maxHistoryRounds: number;
  maxRelatedCases: number;
  caseNoteLimit: number;
  optimizerCaseBudget: number;
}

export const CONTEXT_WINDOW_PRESETS: readonly ContextWindowPreset[] = [
  { id: '1m', label: '1M', tokens: 1048576, note: '超长上下文（DeepSeek / Gemini / GPT-4.1+ / Qwen-Long 等）' },
  { id: '512k', label: '512K', tokens: 524288, note: '长文档与全量历史验卦参考' },
  { id: '256k', label: '256K', tokens: 262144, note: '高容量主流旗舰档位' },
  { id: '128k', label: '128K', tokens: 131072, note: '标准现代主流档位（Kimi / GLM / 通义千问 等）' },
  { id: '64k', label: '64K', tokens: 65536, note: '轻量高速或中小型模型' },
  { id: '32k', label: '32K', tokens: 32768, note: '本地 Ollama / 紧凑窗口' }
];

export const REASONING_EFFORT_PRESETS: readonly ReasoningEffortPreset[] = [
  { id: 'auto', label: 'auto', note: '跟随服务商默认思考策略，不额外下发参数' },
  { id: 'off', label: 'off', note: '关闭深度思考直出结果（DeepSeek 下发 thinking.disabled，Gemini 用最低 128 预算）' },
  { id: 'low', label: 'low', note: '快速响应、简洁直断' },
  { id: 'medium', label: 'medium', note: '均衡推理；DeepSeek 按官方映射下发 high' },
  { id: 'high', label: 'high', note: '充分推演动变、飞伏与应期' },
  { id: 'max', label: 'max', note: '最深度思考（DeepSeek 原样透传；Gemini 用最高预算；其余 OpenAI 兼容端点降为 high）' }
];

/**
 * Provider 预设由 `@yijing/contracts` 单一事实源映射而来，保留 `@yijing/ai` 公开字段形状。
 */
export const PROVIDER_PRESETS: Record<AiProvider, ProviderPreset> = Object.fromEntries(
  AI_PROVIDER_PRESET_DEFINITIONS.map((def) => [
    def.id,
    {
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
    }
  ])
) as Record<AiProvider, ProviderPreset>;

const VALID_PROVIDERS = new Set<string>(Object.keys(PROVIDER_PRESETS));
const VALID_REASONING_EFFORTS = new Set<string>(['auto', 'off', 'low', 'medium', 'high', 'max']);

/**
 * Mask a plaintext API key into a safe display format (e.g. `sk-****abcd`).
 *
 * @param key Plaintext API key.
 * @returns Empty string or masked token.
 */
export function maskApiKey(key: string | null | undefined): string {
  const raw = String(key || '').trim();
  if (!raw) return '';
  if (raw.length <= 8) return '*'.repeat(Math.max(4, raw.length));
  return `${raw.slice(0, 3)}****${raw.slice(-4)}`;
}

/**
 * Redact secrets (Bearer tokens, `key=`/`token=`/`api_key=` assignments, headers, `sk-*`, `AIza*`)
 * from error and log text.
 *
 * @param text Raw message text.
 * @returns Sanitized text safe for client responses and audit logs.
 */
export function sanitizeSecretText(text: unknown): string {
  return String(text || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer ***')
    .replace(/([?&](?:api_?key|key|token)=)[^&\s"'<>]+/gi, '$1***')
    .replace(/(\b(?:api[_-]?key|access[_-]?token|token|key)\s*=\s*)["']?[^\s"'&;,<>]+/gi, '$1***')
    .replace(/((?:["']?(?:api[_-]?key|access[_-]?token|token|key)["']?|x-goog-api-key)\s*:\s*)["']?[^\s"',;}<>]+/gi, '$1***')
    .replace(/(x-api-key\s*[:=]\s*)["']?[^\s"',;]+/gi, '$1***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-***')
    .replace(/\bAIza[A-Za-z0-9_-]{12,}\b/g, 'AIza***');
}

/**
 * Normalize a raw AI configuration input against provider presets, context window bounds, and reasoning effort defaults.
 *
 * @param raw Raw provider configuration object.
 * @returns Normalized `AiRuntimeConfig`.
 */
export function normalizeAiRuntimeConfig(raw: AiRuntimeConfigInput): AiRuntimeConfig {
  const providerCandidate = String(raw.provider || 'custom').trim();
  const provider: AiProvider = VALID_PROVIDERS.has(providerCandidate)
    ? (providerCandidate as AiProvider)
    : 'custom';
  const preset = PROVIDER_PRESETS[provider];

  let parsedCtx: number | null = null;
  if (raw.contextWindow !== undefined && raw.contextWindow !== null && raw.contextWindow !== '') {
    if (typeof raw.contextWindow === 'string') {
      const m = raw.contextWindow.trim().match(/^(\d+(?:\.\d+)?)\s*([km])?$/i);
      if (m) {
        const num = Number(m[1]);
        const unit = (m[2] || '').toLowerCase();
        parsedCtx = unit === 'm' ? Math.round(num * 1048576) : (unit === 'k' ? Math.round(num * 1024) : Math.round(num));
      }
    }
    if (parsedCtx === null) {
      const n = Number(raw.contextWindow);
      if (Number.isFinite(n)) parsedCtx = Math.round(n);
    }
  }
  const rawCtx = parsedCtx && parsedCtx > 0 ? parsedCtx : preset.defaultContextWindow;
  const contextWindow = Math.min(AI_CONTEXT_WINDOW_MAX, Math.max(AI_CONTEXT_WINDOW_MIN, rawCtx));

  const effortRaw = String(raw.reasoningEffort || '').trim().toLowerCase();
  const reasoningEffort: ReasoningEffort = VALID_REASONING_EFFORTS.has(effortRaw)
    ? (effortRaw as ReasoningEffort)
    : preset.defaultReasoningEffort;

  return {
    id: raw.id ?? null,
    name: raw.name || preset.name,
    provider,
    protocol: raw.protocol || preset.protocol,
    baseUrl: String(raw.baseUrl ?? preset.baseUrl ?? '').trim(),
    apiKey: String(raw.apiKey || '').trim(),
    model: String(raw.model || preset.defaultModel || '').trim(),
    contextWindow,
    reasoningEffort,
    isActive: Boolean(raw.isActive),
    isGlobal: Boolean(raw.isGlobal),
    isManaged: Boolean(raw.isManaged || raw.isGlobal),
    source: raw.source || (raw.isManaged || raw.isGlobal ? 'managed' : 'personal')
  };
}

/**
 * Compute dynamic history turns, related-case budget, note excerpt size, and optimizer sample budget
 * from the active model's `contextWindow` (32K ~ 1M+).
 *
 * @param contextWindow Model context window in tokens.
 * @returns Scaled prompt budget parameters.
 */
export function computeContextBudget(contextWindow = 131072): ContextBudget {
  const ctx = Math.min(AI_CONTEXT_WINDOW_MAX, Math.max(AI_CONTEXT_WINDOW_MIN, Math.round(Number(contextWindow) || 131072)));
  if (ctx >= 524288) {
    return { contextWindow: ctx, maxHistoryRounds: 32, maxRelatedCases: 10, caseNoteLimit: 360, optimizerCaseBudget: 30 };
  }
  if (ctx >= 262144) {
    return { contextWindow: ctx, maxHistoryRounds: 24, maxRelatedCases: 8, caseNoteLimit: 300, optimizerCaseBudget: 25 };
  }
  if (ctx >= 131072) {
    return { contextWindow: ctx, maxHistoryRounds: 12, maxRelatedCases: 5, caseNoteLimit: 160, optimizerCaseBudget: 15 };
  }
  if (ctx >= 65536) {
    return { contextWindow: ctx, maxHistoryRounds: 8, maxRelatedCases: 4, caseNoteLimit: 120, optimizerCaseBudget: 12 };
  }
  return { contextWindow: ctx, maxHistoryRounds: 6, maxRelatedCases: 3, caseNoteLimit: 80, optimizerCaseBudget: 10 };
}
