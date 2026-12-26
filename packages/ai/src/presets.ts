/**
 * Modern AI provider presets, context-window budget scaling, reasoning-effort profiles, and secret sanitizers.
 */
import {
  AI_CONTEXT_WINDOW_MAX,
  AI_CONTEXT_WINDOW_MIN,
  type AiProvider,
  type AiSource,
  type ReasoningEffort
} from '@yijing/contracts';

export type AiProtocol = 'openai' | 'anthropic' | 'gemini' | 'local-rule';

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

export const PROVIDER_PRESETS: Record<AiProvider, ProviderPreset> = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-flash',
    recommendedModels: ['deepseek-flash', 'deepseek-v4-pro'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: 'DeepSeek 官方 API（OpenAI 兼容协议，deepseek-flash / deepseek-v4-pro，1M 上下文，思考默认开启）'
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5',
    recommendedModels: ['gpt-5', 'gpt-4.1', 'o4-mini'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'medium',
    requiresApiKey: true,
    description: 'OpenAI Chat Completions 官方接口（1M 上下文与原生推理控制）'
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-pro',
    recommendedModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'medium',
    requiresApiKey: true,
    description: 'Google Gemini generateContent API（原生 1M 上下文与思考预算）'
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    recommendedModels: ['claude-sonnet-4-5', 'claude-opus-4-1'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: 'Anthropic Messages API (/v1/messages，200K/1M 长上下文)'
  },
  qwen: {
    id: 'qwen',
    name: '通义千问 (DashScope)',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3-max',
    recommendedModels: ['qwen3-max', 'qwen-long'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: '阿里云百炼通义千问 OpenAI 兼容接口（最高 1M 上下文）'
  },
  zhipu: {
    id: 'zhipu',
    name: '智谱 GLM',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.5',
    recommendedModels: ['glm-4.5', 'glm-4-plus'],
    defaultContextWindow: 131072,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: '智谱开放平台 GLM 系列接口（128K 主流档位）'
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi (Moonshot)',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k2',
    recommendedModels: ['kimi-k2', 'moonshot-v1-128k'],
    defaultContextWindow: 262144,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: '月之暗面 Kimi OpenAI 兼容接口（256K 高容量上下文）'
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama 本地模型',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3:14b',
    recommendedModels: ['qwen3:14b', 'deepseek-r1:14b'],
    defaultContextWindow: 65536,
    defaultReasoningEffort: 'auto',
    requiresApiKey: false,
    description: '本机 Ollama 服务（无需 API Key，支持 /v1/models 与 /api/tags）'
  },
  custom: {
    id: 'custom',
    name: '自定义 OpenAI 兼容',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'default',
    recommendedModels: [],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'auto',
    requiresApiKey: false,
    description: '任意 OpenAI Chat Completions 兼容端点（OneAPI / vLLM / 私有网关）'
  },
  'local-rule': {
    id: 'local-rule',
    name: '本地正统规则引擎（离线）',
    protocol: 'local-rule',
    baseUrl: '',
    defaultModel: 'classical-rule-engine',
    recommendedModels: ['classical-rule-engine'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'off',
    requiresApiKey: false,
    description: '离线零依赖模式，基于当前激活策略权重与古籍规则生成深度解卦'
  }
};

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
 * Redact secrets (Bearer tokens, query `key=`/`api_key=`, `x-api-key`, `sk-*`, `AIza*`) from error and log text.
 *
 * @param text Raw message text.
 * @returns Sanitized text safe for client responses and audit logs.
 */
export function sanitizeSecretText(text: unknown): string {
  return String(text || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer ***')
    .replace(/([?&](?:api_?key|key|token)=)[^&\s"'<>]+/gi, '$1***')
    .replace(/(x-api-key\s*[:=]\s*)[^\s"',;]+/gi, '$1***')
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
