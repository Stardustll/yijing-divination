import type { AiProvider, ReasoningEffort } from './ai.js';

/**
 * 协议方言：决定请求体与响应解析方式（OpenAI 兼容 / Anthropic Messages / Gemini generateContent / 离线本地规则）。
 */
export type AiProviderProtocol = 'openai' | 'anthropic' | 'gemini' | 'local-rule';

/**
 * Provider 预设的单一事实源定义。
 *
 * 技术字段（`protocol`/`baseUrl`/`defaultModel`/`recommendedModels`/`defaultContextWindow`/
 * `defaultReasoningEffort`/`requiresApiKey`）同时供 `@yijing/ai` 引擎与前端表单使用；
 * `name`/`description` 为引擎与 API 暴露文案，`label`/`uiDescription` 为设置页与管理工作区的界面文案。
 */
export interface AiProviderPresetDefinition {
  id: AiProvider;
  name: string;
  label: string;
  protocol: AiProviderProtocol;
  baseUrl: string;
  defaultModel: string;
  recommendedModels: readonly string[];
  defaultContextWindow: number;
  defaultReasoningEffort: ReasoningEffort;
  requiresApiKey: boolean;
  description: string;
  uiDescription: string;
}

/**
 * 全量内置 Provider 预设（顺序即设置页下拉顺序）。
 */
export const AI_PROVIDER_PRESET_DEFINITIONS: readonly AiProviderPresetDefinition[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    label: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-flash',
    recommendedModels: ['deepseek-flash', 'deepseek-v4-pro'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: 'DeepSeek 官方 API（OpenAI 兼容协议，deepseek-flash / deepseek-v4-pro，1M 上下文，思考默认开启）',
    uiDescription: '支持深度推理与中文古籍语义分析'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    label: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5',
    recommendedModels: ['gpt-5', 'gpt-4.1', 'o4-mini'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'medium',
    requiresApiKey: true,
    description: 'OpenAI Chat Completions 官方接口（1M 上下文与原生推理控制）',
    uiDescription: 'OpenAI 官方接口（兼容推理强度参数）'
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    label: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-pro',
    recommendedModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'medium',
    requiresApiKey: true,
    description: 'Google Gemini generateContent API（原生 1M 上下文与思考预算）',
    uiDescription: '超长上下文窗口，适合连续多轮典籍追问'
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    label: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    recommendedModels: ['claude-sonnet-4-5', 'claude-opus-4-1'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: 'Anthropic Messages API (/v1/messages，200K/1M 长上下文)',
    uiDescription: '结构化思辨严谨，古文引证稳定'
  },
  {
    id: 'qwen',
    name: '通义千问 (DashScope)',
    label: '通义千问 Qwen',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3-max',
    recommendedModels: ['qwen3-max', 'qwen-long'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: '阿里云百炼通义千问 OpenAI 兼容接口（最高 1M 上下文）',
    uiDescription: '阿里云 DashScope OpenAI 兼容协议'
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    label: '智谱 GLM',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.5',
    recommendedModels: ['glm-4.5', 'glm-4-plus'],
    defaultContextWindow: 131072,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: '智谱开放平台 GLM 系列接口（128K 主流档位）',
    uiDescription: '智谱清言开放接口'
  },
  {
    id: 'kimi',
    name: 'Kimi (Moonshot)',
    label: 'Moonshot Kimi',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k2',
    recommendedModels: ['kimi-k2', 'moonshot-v1-128k'],
    defaultContextWindow: 262144,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: '月之暗面 Kimi OpenAI 兼容接口（256K 高容量上下文）',
    uiDescription: '月之暗面长文本模型'
  },
  {
    id: 'ollama',
    name: 'Ollama 本地模型',
    label: 'Ollama（本地模型）',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3:14b',
    recommendedModels: ['qwen3:14b', 'deepseek-r1:14b'],
    defaultContextWindow: 65536,
    defaultReasoningEffort: 'auto',
    requiresApiKey: false,
    description: '本机 Ollama 服务（无需 API Key，支持 /v1/models 与 /api/tags）',
    uiDescription: '本机私有化部署，免联网零外泄'
  },
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容',
    label: '自定义 OpenAI 兼容',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'default',
    recommendedModels: [],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'auto',
    requiresApiKey: false,
    description: '任意 OpenAI Chat Completions 兼容端点（OneAPI / vLLM / 私有网关）',
    uiDescription: '任意 OpenAI Chat Completions 兼容端点'
  },
  {
    id: 'local-rule',
    name: '本地正统规则引擎（离线）',
    label: '本地古典理法引擎（纯离线）',
    protocol: 'local-rule',
    baseUrl: '',
    defaultModel: 'classical-rule-engine',
    recommendedModels: ['classical-rule-engine'],
    defaultContextWindow: 1048576,
    defaultReasoningEffort: 'off',
    requiresApiKey: false,
    description: '离线零依赖模式，基于当前激活策略权重与古籍规则生成深度解卦',
    uiDescription: '纯本地确定性古籍理法解读，无需外部 API Key'
  }
];
