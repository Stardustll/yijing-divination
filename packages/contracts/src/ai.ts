import { z } from 'zod';
import { IsoDateTimeSchema, isSafeEndpointUrl } from './common.js';
import { AiInterpretationRecordSchema, AiUsageTokensSchema } from './readings.js';

export const AI_CONTEXT_WINDOW_MIN = 4096;
export const AI_CONTEXT_WINDOW_MAX = 10485760;

/**
 * Supported AI model providers matching PROVIDER_PRESETS.
 */
export const AiProviderSchema = z.enum([
  'deepseek',
  'openai',
  'gemini',
  'anthropic',
  'qwen',
  'zhipu',
  'kimi',
  'ollama',
  'custom'
]);
export type AiProvider = z.infer<typeof AiProviderSchema>;

/**
 * Reasoning effort levels supported across OpenAI-compatible, Gemini, and Anthropic protocols.
 */
export const ReasoningEffortSchema = z.enum([
  'auto',
  'off',
  'low',
  'medium',
  'high',
  'max'
]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

/**
 * Distribution scope for admin-managed AI channels.
 */
export const AiDistributionScopeSchema = z.enum([
  'all_users',
  'selected_users',
  'admins_only'
]);
export type AiDistributionScope = z.infer<typeof AiDistributionScopeSchema>;

/**
 * Active AI configuration origin.
 */
export const AiSourceSchema = z.enum(['personal', 'managed', 'env', 'none']);
export type AiSource = z.infer<typeof AiSourceSchema>;

const MASKED_API_KEY_RE = /^(\*{4,}|[^\s*]{1,6}\*{4}[^\s*]{1,6}|enc\*{4}\(vault\))$/;

/**
 * API key representation returned by read APIs: empty string or masked secret only (never raw plaintext).
 */
export const MaskedApiKeySchema = z.string().refine(
  (value) => value === '' || MASKED_API_KEY_RE.test(value),
  { message: 'AI 配置响应中的 apiKey 必须为空或脱敏掩码格式' }
);
export type MaskedApiKey = z.infer<typeof MaskedApiKeySchema>;

/**
 * Persisted AI provider configuration record (masked secret by default).
 */
export const AiConfigRecordSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1).max(120),
  provider: AiProviderSchema,
  baseUrl: z.string().max(512),
  apiKey: MaskedApiKeySchema,
  hasApiKey: z.boolean(),
  encryptedAtRest: z.boolean().optional(),
  model: z.string().max(160),
  contextWindow: z.number().int().min(AI_CONTEXT_WINDOW_MIN).max(AI_CONTEXT_WINDOW_MAX),
  reasoningEffort: ReasoningEffortSchema,
  isActive: z.boolean(),
  enabled: z.boolean(),
  distributionScope: AiDistributionScopeSchema,
  targetUserIds: z.array(z.string().min(1).max(128)),
  description: z.string().max(240),
  isGlobal: z.boolean().optional(),
  isManaged: z.boolean().optional(),
  isDefaultManaged: z.boolean().optional(),
  readOnly: z.boolean().optional(),
  managedScopeLabel: z.string().max(64).optional(),
  lastTestedAt: IsoDateTimeSchema.nullable().optional(),
  lastTestOk: z.boolean().nullable().optional(),
  lastTestLatencyMs: z.number().int().nonnegative().nullable().optional(),
  lastTestError: z.string().max(500).optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable().optional(),
  syncSeq: z.number().int().nonnegative().optional()
});
export type AiConfigRecord = z.infer<typeof AiConfigRecordSchema>;

/**
 * Request payload to create or update a personal or managed AI configuration.
 */
export const AiConfigUpsertRequestSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(120),
  provider: AiProviderSchema,
  baseUrl: z.string().trim().max(512).default(''),
  apiKey: z.string().trim().max(512).optional(),
  model: z.string().trim().max(160).default(''),
  contextWindow: z.number().int().min(AI_CONTEXT_WINDOW_MIN).max(AI_CONTEXT_WINDOW_MAX).optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
  isActive: z.boolean().optional(),
  enabled: z.boolean().optional(),
  distributionScope: AiDistributionScopeSchema.optional(),
  targetUserIds: z.array(z.string().trim().min(1).max(128)).max(500).optional(),
  description: z.string().trim().max(240).optional()
}).superRefine((val, ctx) => {
  if (val.baseUrl && !isSafeEndpointUrl(val.baseUrl)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['baseUrl'],
      message: 'AI 服务 Base URL 必须为合法且不含凭据或元数据地址的 HTTP/HTTPS URL'
    });
  }
  if (val.distributionScope === 'selected_users' && (!val.targetUserIds || val.targetUserIds.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['targetUserIds'],
      message: '定向下发模式必须至少选择 1 位目标用户'
    });
  }
});
export type AiConfigUpsertRequest = z.infer<typeof AiConfigUpsertRequestSchema>;

/**
 * Default per-user managed AI concurrency cap applied even when `dailyLimitPerUser` is unlimited (0).
 */
export const DEFAULT_MAX_CONCURRENT_PER_USER = 3;

/**
 * Site-wide managed AI distribution and quota policy.
 */
export const AiPolicySchema = z.object({
  enabled: z.boolean(),
  allowUserCustomAi: z.boolean(),
  dailyLimitPerUser: z.number().int().min(0).max(10000),
  maxConcurrentPerUser: z.number().int().min(1).max(100).default(DEFAULT_MAX_CONCURRENT_PER_USER)
});
export type AiPolicy = z.infer<typeof AiPolicySchema>;

/**
 * Daily managed AI quota snapshot for the current user (Beijing UTC+8 day boundary).
 */
export const ManagedAiQuotaSchema = z.object({
  dailyLimit: z.number().int().min(0).max(10000),
  usedToday: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative().nullable()
});
export type ManagedAiQuota = z.infer<typeof ManagedAiQuotaSchema>;

/**
 * Current tenant active AI summary (no raw keys or upstream URLs).
 */
export const AiStatusSchema = z.object({
  configured: z.boolean(),
  provider: AiProviderSchema.nullable(),
  model: z.string().max(160),
  name: z.string().max(120),
  id: z.number().int().positive().nullable(),
  contextWindow: z.number().int().min(AI_CONTEXT_WINDOW_MIN).max(AI_CONTEXT_WINDOW_MAX),
  reasoningEffort: ReasoningEffortSchema,
  source: AiSourceSchema,
  isManaged: z.boolean(),
  allowUserCustomAi: z.boolean(),
  managedQuota: ManagedAiQuotaSchema
});
export type AiStatus = z.infer<typeof AiStatusSchema>;

/**
 * Tracked AI invocation action types.
 */
export const AiUsageActionSchema = z.enum(['interpret', 'followup', 'optimize', 'test']);
export type AiUsageAction = z.infer<typeof AiUsageActionSchema>;

/**
 * Outcome status for an AI usage log entry.
 */
export const AiUsageStatusSchema = z.enum(['ok', 'error', 'aborted']);
export type AiUsageStatus = z.infer<typeof AiUsageStatusSchema>;

/**
 * Persisted AI invocation telemetry and quota audit log record.
 */
export const AiUsageLogRecordSchema = z.object({
  id: z.number().int().positive(),
  userId: z.string().min(1).max(128),
  configId: z.number().int().positive().nullable(),
  configName: z.string().max(120),
  isManaged: z.boolean(),
  action: AiUsageActionSchema,
  provider: z.string().max(64),
  model: z.string().max(160),
  status: AiUsageStatusSchema,
  latencyMs: z.number().int().nonnegative(),
  promptTokens: z.number().int().nonnegative().nullable(),
  completionTokens: z.number().int().nonnegative().nullable(),
  totalTokens: z.number().int().nonnegative().nullable(),
  errorMessage: z.string().max(500),
  createdAt: IsoDateTimeSchema
});
export type AiUsageLogRecord = z.infer<typeof AiUsageLogRecordSchema>;

/**
 * Request payload to start an AI interpretation for a reading or ephemeral chart.
 */
export const InterpretRequestSchema = z.object({
  chartId: z.string().trim().min(1).max(64).optional(),
  chart: z.record(z.unknown()).optional(),
  aiConfigId: z.number().int().positive().optional(),
  stream: z.boolean().default(true),
  followUpQuestion: z.string().trim().max(2000).optional()
}).refine((val) => Boolean(val.chartId || val.chart), {
  message: '解卦请求必须提供 chartId 或 chart 盘面对象'
});
export type InterpretRequest = z.infer<typeof InterpretRequestSchema>;

/**
 * Request payload to ask a follow-up question on an existing reading.
 */
export const FollowUpRequestSchema = z.object({
  chartId: z.string().trim().min(1).max(64),
  question: z.string().trim().min(1).max(2000),
  aiConfigId: z.number().int().positive().optional(),
  stream: z.boolean().default(true)
});
export type FollowUpRequest = z.infer<typeof FollowUpRequestSchema>;

/**
 * Discriminated union of Server-Sent Events emitted during streaming AI interpretation.
 */
export const AiSseEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('meta'),
    chartId: z.string().min(1).max(64).nullable(),
    strategy: z.object({
      id: z.number().int().positive(),
      version: z.number().int().positive(),
      name: z.string().min(1).max(120)
    }).nullable(),
    isManaged: z.boolean(),
    provider: AiProviderSchema,
    model: z.string().max(160),
    contextWindow: z.number().int().min(AI_CONTEXT_WINDOW_MIN).max(AI_CONTEXT_WINDOW_MAX),
    reasoningEffort: ReasoningEffortSchema,
    aiStatus: AiStatusSchema.optional()
  }),
  z.object({
    type: z.literal('delta'),
    text: z.string()
  }),
  z.object({
    type: z.literal('reasoning'),
    text: z.string()
  }),
  z.object({
    type: z.literal('done'),
    chartId: z.string().min(1).max(64).nullable(),
    interpretation: z.string(),
    interpretationRecord: AiInterpretationRecordSchema.nullable().optional(),
    userInterpretationRecord: AiInterpretationRecordSchema.nullable().optional(),
    provider: z.string().max(64),
    model: z.string().max(160),
    latencyMs: z.number().int().nonnegative(),
    isManaged: z.boolean().default(false),
    usage: AiUsageTokensSchema.nullable().optional(),
    managedQuota: ManagedAiQuotaSchema.optional()
  }),
  z.object({
    type: z.literal('error'),
    error: z.string().min(1).max(1000),
    code: z.string().min(1).max(64).optional(),
    retryable: z.boolean().optional()
  })
]);
export type AiSseEvent = z.infer<typeof AiSseEventSchema>;

/**
 * Connectivity test probe response for an AI configuration.
 */
export const AiConnectionTestResultSchema = z.object({
  ok: z.boolean(),
  provider: z.string().max(64),
  model: z.string().max(160),
  latencyMs: z.number().int().nonnegative(),
  error: z.string().max(500).optional()
});
export type AiConnectionTestResult = z.infer<typeof AiConnectionTestResultSchema>;

/**
 * Upstream model discovery response.
 */
export const ProviderModelsResponseSchema = z.object({
  ok: z.boolean(),
  provider: AiProviderSchema,
  models: z.array(z.string().min(1).max(160))
});
export type ProviderModelsResponse = z.infer<typeof ProviderModelsResponseSchema>;

/**
 * 已下线的本地模板解卦渠道标识：仅用于读取历史 `ai_configs` 行时静默过滤，禁止用于任何新建、展示或调用路径。
 */
export const LEGACY_LOCAL_RULE_PROVIDER = 'local-rule';

/**
 * 判断历史 AI 配置记录是否属于已下线的本地模板解卦渠道。
 *
 * @param provider 历史记录中的 provider 字段
 * @returns 是否为需静默过滤的历史渠道
 */
export function isLegacyLocalRuleProvider(provider: unknown): boolean {
  return String(provider ?? '') === LEGACY_LOCAL_RULE_PROVIDER;
}
