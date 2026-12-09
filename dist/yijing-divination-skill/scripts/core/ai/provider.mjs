/**
 * 多服务商现代化 AI 调用层：支持 OpenAI 兼容、Anthropic、Gemini 三大协议的同步补全、SSE 流式输出、在线模型拉取与连通探测。
 * 遵循现代推理与旗舰模型规范：默认不发送过时的 temperature 参数，以 contextWindow / maxOutputTokens / reasoningEffort 与 AbortSignal 为核心控制面。
 */

export const CONTEXT_WINDOW_PRESETS = [
  { id: '1m', label: '1M', tokens: 1048576, note: '超长上下文（Gemini / GPT-4.1+ / Qwen-Long 等）' },
  { id: '512k', label: '512K', tokens: 524288, note: '长文档与全量历史验卦参考' },
  { id: '256k', label: '256K', tokens: 262144, note: '高容量主流旗舰档位' },
  { id: '128k', label: '128K', tokens: 131072, note: '标准现代主流档位（DeepSeek / Kimi / GLM 等）' },
  { id: '64k', label: '64K', tokens: 65536, note: '轻量高速或中小型模型' },
  { id: '32k', label: '32K', tokens: 32768, note: '本地 Ollama / 紧凑窗口' }
];

export const MAX_OUTPUT_PRESETS = [
  { id: 'auto', label: '自动', tokens: 0 },
  { id: '4k', label: '4K', tokens: 4096 },
  { id: '8k', label: '8K', tokens: 8192 },
  { id: '16k', label: '16K', tokens: 16384 },
  { id: '32k', label: '32K', tokens: 32768 },
  { id: '64k', label: '64K', tokens: 65536 }
];

export const REASONING_EFFORT_PRESETS = [
  { id: 'auto', label: '自动', note: '遵循模型默认推理策略' },
  { id: 'low', label: '轻度', note: '快速响应、简洁直断' },
  { id: 'medium', label: '均衡', note: '兼顾速度与卦理推演深度' },
  { id: 'high', label: '深度', note: '充分推演动变、飞伏与应期' },
  { id: 'off', label: '关闭', note: '禁用扩展思考、直出结果' }
];

export const PROVIDER_PRESETS = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-reasoner',
    recommendedModels: ['deepseek-reasoner', 'deepseek-chat'],
    defaultContextWindow: 131072,
    defaultMaxOutputTokens: 8192,
    defaultReasoningEffort: 'auto',
    requiresApiKey: true,
    description: 'DeepSeek 官方 API（OpenAI 兼容协议，支持推理与通用模型）'
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5',
    recommendedModels: ['gpt-5', 'gpt-4.1', 'o4-mini'],
    defaultContextWindow: 1048576,
    defaultMaxOutputTokens: 16384,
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
    defaultMaxOutputTokens: 16384,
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
    defaultMaxOutputTokens: 16384,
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
    defaultMaxOutputTokens: 8192,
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
    defaultMaxOutputTokens: 8192,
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
    defaultMaxOutputTokens: 8192,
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
    defaultMaxOutputTokens: 8192,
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
    defaultMaxOutputTokens: 8192,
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
    defaultMaxOutputTokens: 0,
    defaultReasoningEffort: 'off',
    requiresApiKey: false,
    description: '离线零依赖模式，基于当前激活策略权重与古籍规则生成深度解卦'
  }
};

const VALID_REASONING_EFFORTS = new Set(['auto', 'low', 'medium', 'high', 'off']);
const GEMINI_THINKING_BUDGET = { off: 0, low: 1024, medium: 4096, high: 16384 };

/**
 * 将原始配置按服务商预设补齐协议类型、默认地址与现代化模型参数（上下文窗口、输出上限、思考深度）。
 *
 * @param {object} raw 原始 AI 配置对象
 * @returns {object} 归一化后的运行时配置
 */
function normalizeRuntimeConfig(raw) {
  const provider = String(raw.provider || 'custom').trim();
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;

  const parseTokenSize = (val) => {
    if (val === undefined || val === null || val === '') return null;
    if (typeof val === 'string') {
      const m = val.trim().match(/^(\d+(?:\.\d+)?)\s*([km])?$/i);
      if (m) {
        const num = Number(m[1]);
        const unit = (m[2] || '').toLowerCase();
        if (unit === 'm') return Math.round(num * 1048576);
        if (unit === 'k') return Math.round(num * 1024);
        return Math.round(num);
      }
    }
    const n = Number(val);
    return Number.isFinite(n) ? Math.round(n) : null;
  };

  const parsedCtx = parseTokenSize(raw.contextWindow);
  const contextWindow = parsedCtx && parsedCtx > 0 ? parsedCtx : (preset.defaultContextWindow ?? 1048576);

  const rawMaxOut = raw.maxOutputTokens !== undefined && raw.maxOutputTokens !== null && raw.maxOutputTokens !== ''
    ? parseTokenSize(raw.maxOutputTokens)
    : parseTokenSize(raw.maxTokens);
  const maxOutputTokens = rawMaxOut !== null && rawMaxOut >= 0
    ? rawMaxOut
    : (preset.defaultMaxOutputTokens ?? 8192);

  const effortRaw = String(raw.reasoningEffort || '').trim().toLowerCase();
  const reasoningEffort = VALID_REASONING_EFFORTS.has(effortRaw)
    ? effortRaw
    : (preset.defaultReasoningEffort || 'auto');

  return {
    id: raw.id ?? null,
    name: raw.name || preset.name,
    provider,
    protocol: raw.protocol || preset.protocol,
    baseUrl: String(raw.baseUrl || preset.baseUrl || '').trim(),
    apiKey: String(raw.apiKey || '').trim(),
    model: String(raw.model || preset.defaultModel || '').trim(),
    contextWindow,
    maxOutputTokens,
    maxTokens: maxOutputTokens,
    reasoningEffort,
    isActive: Boolean(raw.isActive)
  };
}

/**
 * 解析当前生效的 AI 服务配置：优先使用请求覆盖（支持配置 ID 或完整对象），其次读取数据库激活配置，最后回退至环境变量。
 *
 * @param {object|null} db createDatabase() 返回的数据库实例
 * @param {object|number|string} [overrideConfig] 可选单次调用覆盖配置或配置 ID
 * @returns {object|null} 归一化后的可用配置（含明文密钥），未配置时返回 null
 */
export function resolveActiveAiConfig(db, overrideConfig) {
  if (overrideConfig !== undefined && overrideConfig !== null) {
    if (typeof overrideConfig === 'number' || typeof overrideConfig === 'string') {
      const byId = db?.getAiConfigById(Number(overrideConfig), { includeSecret: true });
      return byId ? normalizeRuntimeConfig(byId) : null;
    }
    if (typeof overrideConfig === 'object') {
      const refId = overrideConfig.id ?? overrideConfig.configId;
      const stored = refId && db
        ? db.getAiConfigById(refId, { includeSecret: true })
        : (overrideConfig.name && db
          ? db.listAiConfigs().find((c) => c.name === overrideConfig.name)
          : null);
      const storedWithSecret = stored?.id && db
        ? db.getAiConfigById(stored.id, { includeSecret: true })
        : null;

      const incomingKey = String(overrideConfig.apiKey || '').trim();
      const useStoredKey = (!incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey)) && storedWithSecret;

      if (overrideConfig.provider || overrideConfig.baseUrl || overrideConfig.model) {
        return normalizeRuntimeConfig({
          ...(storedWithSecret || {}),
          ...overrideConfig,
          id: refId ?? storedWithSecret?.id ?? null,
          apiKey: useStoredKey ? storedWithSecret.apiKey : incomingKey
        });
      }
      if (storedWithSecret) {
        return normalizeRuntimeConfig(storedWithSecret);
      }
    }
  }

  const dbActive = db?.getActiveAiConfig({ includeSecret: true });
  if (dbActive) {
    return normalizeRuntimeConfig(dbActive);
  }

  const envProvider = process.env.YIJING_AI_PROVIDER?.trim();
  const envBaseUrl = process.env.YIJING_AI_BASE_URL?.trim();
  const envApiKey = process.env.YIJING_AI_API_KEY?.trim();
  const envModel = process.env.YIJING_AI_MODEL?.trim();
  if (envProvider || envBaseUrl || envApiKey || envModel) {
    return normalizeRuntimeConfig({
      name: `环境变量 (${envProvider || 'openai'})`,
      provider: envProvider || (envBaseUrl ? 'custom' : 'openai'),
      baseUrl: envBaseUrl,
      apiKey: envApiKey,
      model: envModel,
      contextWindow: process.env.YIJING_AI_CONTEXT_WINDOW,
      maxOutputTokens: process.env.YIJING_AI_MAX_OUTPUT_TOKENS ?? process.env.YIJING_AI_MAX_TOKENS,
      reasoningEffort: process.env.YIJING_AI_REASONING_EFFORT,
      isActive: true
    });
  }

  return null;
}

/**
 * 依据协议类型构造对应服务商的现代化请求 URL、请求头与请求体（默认不发送 temperature，按需透传输出上限与思考深度）。
 *
 * @param {object} runtimeConfig 归一化后的 AI 配置
 * @param {object} options 调用参数
 * @param {boolean} stream 是否开启流式输出
 * @returns {{ url: string, headers: Record<string, string>, body: object, sentReasoningControl: boolean }} HTTP 请求参数
 */
function buildProtocolRequest(runtimeConfig, options, stream) {
  const {
    systemPrompt = '',
    messages = [],
    responseFormatJson = false,
    omitReasoningEffort = false
  } = options;
  const maxOutputRaw = options.maxOutputTokens ?? options.maxTokens ?? runtimeConfig.maxOutputTokens;
  const maxOutputTokens = Number.isFinite(Number(maxOutputRaw)) ? Math.max(0, Math.round(Number(maxOutputRaw))) : 0;
  const effortCandidate = String(options.reasoningEffort || runtimeConfig.reasoningEffort || 'auto').trim().toLowerCase();
  const reasoningEffort = VALID_REASONING_EFFORTS.has(effortCandidate) ? effortCandidate : 'auto';
  const cleanBase = runtimeConfig.baseUrl.replace(/\/+$/, '');

  if (runtimeConfig.protocol === 'anthropic') {
    const url = /\/messages$/.test(cleanBase) ? cleanBase : `${cleanBase}/v1/messages`;
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01'
    };
    if (runtimeConfig.apiKey) headers['x-api-key'] = runtimeConfig.apiKey;
    const body = {
      model: runtimeConfig.model,
      max_tokens: maxOutputTokens > 0 ? maxOutputTokens : 8192,
      messages: messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') }))
    };
    if (systemPrompt) body.system = systemPrompt;
    if (stream) body.stream = true;
    return { url, headers, body, sentReasoningControl: false };
  }

  if (runtimeConfig.protocol === 'gemini') {
    const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const sep = action.includes('?') ? '&' : '?';
    const keyQuery = runtimeConfig.apiKey ? `${sep}key=${encodeURIComponent(runtimeConfig.apiKey)}` : '';
    const url = `${cleanBase}/models/${encodeURIComponent(runtimeConfig.model)}:${action}${keyQuery}`;
    const generationConfig = {};
    let sentReasoningControl = false;
    if (maxOutputTokens > 0) {
      generationConfig.maxOutputTokens = maxOutputTokens;
    }
    if (responseFormatJson && !stream) {
      generationConfig.responseMimeType = 'application/json';
    }
    if (!omitReasoningEffort && reasoningEffort !== 'auto' && GEMINI_THINKING_BUDGET[reasoningEffort] !== undefined) {
      generationConfig.thinkingConfig = { thinkingBudget: GEMINI_THINKING_BUDGET[reasoningEffort] };
      sentReasoningControl = true;
    }
    const body = {
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(m.content || '') }]
      }))
    };
    if (Object.keys(generationConfig).length > 0) {
      body.generationConfig = generationConfig;
    }
    if (systemPrompt) {
      body.systemInstruction = { parts: [{ text: systemPrompt }] };
    }
    return { url, headers: { 'Content-Type': 'application/json' }, body, sentReasoningControl };
  }

  // OpenAI 兼容协议：省略 temperature，按需发送 max_tokens 与 reasoning_effort
  const url = /\/chat\/completions$/.test(cleanBase) ? cleanBase : `${cleanBase}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (runtimeConfig.apiKey) headers.Authorization = `Bearer ${runtimeConfig.apiKey}`;
  const fullMessages = [];
  if (systemPrompt) fullMessages.push({ role: 'system', content: systemPrompt });
  for (const m of messages) {
    fullMessages.push({ role: m.role, content: String(m.content || '') });
  }
  const body = {
    model: runtimeConfig.model,
    messages: fullMessages
  };
  if (maxOutputTokens > 0) {
    body.max_tokens = maxOutputTokens;
  }
  let sentReasoningControl = false;
  if (!omitReasoningEffort && (reasoningEffort === 'low' || reasoningEffort === 'medium' || reasoningEffort === 'high')) {
    body.reasoning_effort = reasoningEffort;
    sentReasoningControl = true;
  }
  if (stream) body.stream = true;
  if (responseFormatJson && !stream) {
    body.response_format = { type: 'json_object' };
  }
  return { url, headers, body, sentReasoningControl };
}

/**
 * 从三大协议的非流式 JSON 响应体中提取文本与用量信息。
 *
 * @param {string} protocol 协议类型（openai / anthropic / gemini）
 * @param {object} data 解析后的 JSON 响应对象
 * @param {string} fallbackModel 兜底模型名
 * @returns {{ text: string, usage: object|null, model: string }} 提取结果
 */
function parseCompletionJson(protocol, data, fallbackModel) {
  if (protocol === 'anthropic') {
    const text = Array.isArray(data.content)
      ? data.content.filter((b) => b.type === 'text').map((b) => b.text).join('')
      : '';
    return { text, usage: data.usage || null, model: data.model || fallbackModel };
  }

  if (protocol === 'gemini') {
    const parts = data.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || '').join('');
    return { text, usage: data.usageMetadata || null, model: data.modelVersion || fallbackModel };
  }

  const content = data.choices?.[0]?.message?.content;
  const text = Array.isArray(content)
    ? content.map((p) => (typeof p === 'string' ? p : p.text || '')).join('')
    : String(content || '');
  return { text, usage: data.usage || null, model: data.model || fallbackModel };
}

/**
 * 发起同步 AI 对话补全请求（支持 OpenAI 兼容、Anthropic、Gemini 协议、reasoning_effort 400 优雅降级与 AbortSignal 中断）。
 *
 * @param {object} config AI 服务配置对象
 * @param {object} options 调用参数
 * @param {string} [options.systemPrompt] 系统提示词
 * @param {Array<{ role: string, content: string }>} options.messages 对话消息数组
 * @param {number} [options.maxOutputTokens] 最大输出 token（0 表示自动）
 * @param {number} [options.maxTokens] 兼容旧参数名的最大输出 token
 * @param {string} [options.reasoningEffort] 思考深度（auto / low / medium / high / off）
 * @param {boolean} [options.responseFormatJson] 是否要求输出 JSON 对象
 * @param {AbortSignal} [options.signal] 外部中止信号
 * @param {number} [options.timeoutMs=90000] 超时毫秒数
 * @returns {Promise<{ text: string, usage: object|null, model: string, provider: string }>} 模型回复与用量
 */
export async function callAiCompletion(config, options) {
  const runtimeConfig = normalizeRuntimeConfig(config);
  if (runtimeConfig.protocol === 'local-rule') {
    throw new Error('local-rule 为本地离线规则引擎，请通过解卦器本地推演通道调用');
  }
  if (!runtimeConfig.baseUrl) {
    throw new Error('AI 服务配置缺少 Base URL');
  }

  const timeoutMs = options.timeoutMs ?? 90000;
  let useJsonFormat = Boolean(options.responseFormatJson);
  let omitReasoningEffort = false;
  let res;
  let rawText = '';

  for (let attempt = 0; attempt < 3; attempt++) {
    const reqSpec = buildProtocolRequest(runtimeConfig, { ...options, responseFormatJson: useJsonFormat, omitReasoningEffort }, false);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
    res = await fetch(reqSpec.url, {
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal
    });
    rawText = await res.text();
    if (res.ok || res.status !== 400) break;

    let retried = false;
    if (reqSpec.sentReasoningControl && !omitReasoningEffort && !/response_format/i.test(rawText)) {
      omitReasoningEffort = true;
      retried = true;
    } else if (reqSpec.sentReasoningControl && !omitReasoningEffort && /reasoning_effort|reasoning|thinking/i.test(rawText)) {
      omitReasoningEffort = true;
      retried = true;
    }
    if (useJsonFormat && runtimeConfig.protocol === 'openai' && /response_format/i.test(rawText)) {
      useJsonFormat = false;
      retried = true;
    }
    if (!retried) break;
  }

  if (!res.ok) {
    throw new Error(`AI 服务请求失败 (HTTP ${res.status}): ${rawText.slice(0, 300)}`);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`AI 服务返回非 JSON 响应: ${rawText.slice(0, 200)}`);
  }

  const parsed = parseCompletionJson(runtimeConfig.protocol, data, runtimeConfig.model);
  return {
    text: parsed.text,
    usage: parsed.usage,
    model: parsed.model,
    provider: runtimeConfig.provider
  };
}

/**
 * 发起 SSE 流式 AI 对话补全请求，实时按文本增量回调 onDelta，支持 reasoning_effort 400 自动降级与 AbortSignal 实时中断。
 *
 * @param {object} config AI 服务配置对象
 * @param {object} options 调用参数
 * @param {string} [options.systemPrompt] 系统提示词
 * @param {Array<{ role: string, content: string }>} options.messages 对话消息数组
 * @param {number} [options.maxOutputTokens] 最大输出 token（0 表示自动）
 * @param {number} [options.maxTokens] 兼容旧参数名的最大输出 token
 * @param {string} [options.reasoningEffort] 思考深度（auto / low / medium / high / off）
 * @param {(delta: string) => void} [options.onDelta] 增量文本回调
 * @param {AbortSignal} [options.signal] 外部中止信号（用于停止生成）
 * @param {number} [options.timeoutMs=120000] 超时毫秒数
 * @returns {Promise<{ text: string, usage: object|null, model: string, provider: string }>} 完整回复文本与用量
 */
export async function streamAiCompletion(config, options) {
  const runtimeConfig = normalizeRuntimeConfig(config);
  if (runtimeConfig.protocol === 'local-rule') {
    throw new Error('local-rule 为本地离线规则引擎，请通过解卦器本地推演通道调用');
  }
  if (!runtimeConfig.baseUrl) {
    throw new Error('AI 服务配置缺少 Base URL');
  }

  const timeoutMs = options.timeoutMs ?? 120000;
  let omitReasoningEffort = false;
  let res;
  let errText = '';

  for (let attempt = 0; attempt < 2; attempt++) {
    const reqSpec = buildProtocolRequest(runtimeConfig, { ...options, omitReasoningEffort }, true);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
    res = await fetch(reqSpec.url, {
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal
    });
    if (res.ok) break;
    errText = await res.text();
    if (res.status === 400 && reqSpec.sentReasoningControl && !omitReasoningEffort) {
      omitReasoningEffort = true;
      continue;
    }
    break;
  }

  if (!res.ok) {
    throw new Error(`AI 流式请求失败 (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    const data = await res.json();
    const parsed = parseCompletionJson(runtimeConfig.protocol, data, runtimeConfig.model);
    if (parsed.text && options.onDelta) options.onDelta(parsed.text);
    return { text: parsed.text, usage: parsed.usage, model: parsed.model, provider: runtimeConfig.provider };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';
  let usage = null;
  let resolvedModel = runtimeConfig.model;

  const onExternalAbort = () => {
    reader.cancel().catch(() => {});
  };
  if (options.signal) {
    if (options.signal.aborted) {
      await reader.cancel().catch(() => {});
      throw new DOMException('AI 流式生成已中止', 'AbortError');
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const handleSseLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;

    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return;
    }

    if (chunk.model) resolvedModel = chunk.model;

    let delta = '';
    if (runtimeConfig.protocol === 'anthropic') {
      if (chunk.type === 'content_block_delta' && chunk.delta?.text) {
        delta = chunk.delta.text;
      }
      if (chunk.message?.usage) usage = { ...(usage || {}), ...chunk.message.usage };
      if (chunk.usage) usage = { ...(usage || {}), ...chunk.usage };
    } else if (runtimeConfig.protocol === 'gemini') {
      const parts = chunk.candidates?.[0]?.content?.parts || [];
      delta = parts.map((p) => p.text || '').join('');
      if (chunk.usageMetadata) usage = chunk.usageMetadata;
    } else {
      const choice = chunk.choices?.[0];
      delta = choice?.delta?.content ?? choice?.message?.content ?? '';
      if (chunk.usage) usage = chunk.usage;
    }

    if (delta) {
      fullText += delta;
      if (options.onDelta) options.onDelta(delta);
    }
  };

  try {
    while (true) {
      if (options.signal?.aborted) {
        throw new DOMException('AI 流式生成已中止', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (options.signal?.aborted) {
        throw new DOMException('AI 流式生成已中止', 'AbortError');
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) handleSseLine(line);
    }
    if (options.signal?.aborted) {
      throw new DOMException('AI 流式生成已中止', 'AbortError');
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) handleSseLine(line);
    }
  } finally {
    options.signal?.removeEventListener('abort', onExternalAbort);
  }

  return {
    text: fullText,
    usage,
    model: resolvedModel,
    provider: runtimeConfig.provider
  };
}

/**
 * 在线拉取指定服务商当前可用的模型 ID 列表（支持 OpenAI 兼容 /models、Ollama /api/tags、Gemini /models 与 Anthropic /v1/models 或预设回退）。
 *
 * @param {object} config 待查询的 AI 服务配置
 * @returns {Promise<{ ok: boolean, models: string[], source: 'remote'|'preset', error?: string }>} 可用模型列表与来源
 */
export async function fetchProviderModels(config) {
  if (!config) {
    return { ok: false, models: [], source: 'preset', error: '未提供有效的 AI 服务配置' };
  }

  const runtimeConfig = normalizeRuntimeConfig(config);
  const preset = PROVIDER_PRESETS[runtimeConfig.provider] || PROVIDER_PRESETS.custom;
  const fallbackModels = [...(preset.recommendedModels || [])];

  if (runtimeConfig.protocol === 'local-rule') {
    return { ok: true, models: fallbackModels.length ? fallbackModels : ['classical-rule-engine'], source: 'preset' };
  }
  if (!runtimeConfig.baseUrl) {
    return { ok: fallbackModels.length > 0, models: fallbackModels, source: 'preset', error: '缺少 Base URL，已返回预设推荐列表' };
  }

  const cleanBase = runtimeConfig.baseUrl.replace(/\/+$/, '');
  const dedupeModels = (list) => [...new Set(list.map((m) => String(m || '').trim()).filter(Boolean))];

  try {
    if (runtimeConfig.protocol === 'gemini') {
      const keyQuery = runtimeConfig.apiKey ? `?key=${encodeURIComponent(runtimeConfig.apiKey)}` : '';
      const res = await fetch(`${cleanBase}/models${keyQuery}`, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) {
        const text = await res.text();
        return { ok: false, models: fallbackModels, source: 'preset', error: `Gemini 模型拉取失败 (HTTP ${res.status}): ${text.slice(0, 180)}` };
      }
      const data = await res.json();
      const rawList = Array.isArray(data.models) ? data.models : [];
      const models = dedupeModels(
        rawList
          .filter((m) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
          .map((m) => String(m.name || '').replace(/^models\//, ''))
      );
      if (models.length > 0) return { ok: true, models, source: 'remote' };
      return { ok: true, models: fallbackModels, source: 'preset' };
    }

    if (runtimeConfig.protocol === 'anthropic') {
      if (!runtimeConfig.apiKey) {
        return { ok: true, models: fallbackModels, source: 'preset' };
      }
      const v1Base = /\/v1$/.test(cleanBase) ? cleanBase : `${cleanBase}/v1`;
      const res = await fetch(`${v1Base}/models`, {
        headers: {
          'x-api-key': runtimeConfig.apiKey,
          'anthropic-version': '2023-06-01'
        },
        signal: AbortSignal.timeout(12000)
      });
      if (!res.ok) {
        const text = await res.text();
        return { ok: true, models: fallbackModels, source: 'preset', error: `Anthropic 远端拉取失败 (HTTP ${res.status})，已回退预设推荐列表: ${text.slice(0, 140)}` };
      }
      const data = await res.json();
      const models = dedupeModels((Array.isArray(data.data) ? data.data : []).map((m) => m.id || m.name));
      if (models.length > 0) return { ok: true, models, source: 'remote' };
      return { ok: true, models: fallbackModels, source: 'preset' };
    }

    // OpenAI 兼容协议与 Ollama
    const apiBase = cleanBase.replace(/\/chat\/completions$/, '');
    const headers = {};
    if (runtimeConfig.apiKey) headers.Authorization = `Bearer ${runtimeConfig.apiKey}`;
    let lastError = '';

    try {
      const res = await fetch(`${apiBase}/models`, { headers, signal: AbortSignal.timeout(12000) });
      if (res.ok) {
        const data = await res.json();
        const rawItems = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
        const models = dedupeModels(rawItems.map((item) => (typeof item === 'string' ? item : (item?.id || item?.name))));
        if (models.length > 0) {
          return { ok: true, models, source: 'remote' };
        }
        lastError = '服务返回空模型列表';
      } else {
        lastError = `HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`;
      }
    } catch (err) {
      lastError = err.message;
    }

    if (runtimeConfig.provider === 'ollama') {
      const ollamaRoot = apiBase.replace(/\/v1$/, '');
      const tagRes = await fetch(`${ollamaRoot}/api/tags`, { signal: AbortSignal.timeout(10000) });
      if (tagRes.ok) {
        const tagData = await tagRes.json();
        const models = dedupeModels((Array.isArray(tagData.models) ? tagData.models : []).map((m) => m.name || m.model));
        if (models.length > 0) {
          return { ok: true, models, source: 'remote' };
        }
      }
    }

    return { ok: false, models: fallbackModels, source: 'preset', error: `拉取模型列表失败（${lastError}）` };
  } catch (err) {
    return { ok: false, models: fallbackModels, source: 'preset', error: `拉取模型列表失败（${err.message}）` };
  }
}

/**
 * 发送极简健康探测请求以验证 AI 服务连通性、密钥有效性与响应延迟（不发送过时 temperature 参数）。
 *
 * @param {object} config 待测试的 AI 服务配置
 * @returns {Promise<{ ok: boolean, provider: string, model: string, latencyMs: number, reply: string, error?: string }>} 连通性测试结果
 */
export async function testAiConnection(config) {
  const start = Date.now();
  if (!config) {
    return { ok: false, provider: 'none', model: '', latencyMs: 0, reply: '', error: '未找到待测 AI 配置' };
  }
  const runtimeConfig = normalizeRuntimeConfig(config);
  if (runtimeConfig.protocol === 'local-rule') {
    return {
      ok: true,
      provider: 'local-rule',
      model: runtimeConfig.model,
      latencyMs: Date.now() - start,
      reply: '本地正统规则引擎就绪（零网络离线运行）'
    };
  }

  try {
    const res = await callAiCompletion(runtimeConfig, {
      systemPrompt: '你是连接探测助手。',
      messages: [{ role: 'user', content: '请简短回复“连接正常”四字。' }],
      maxOutputTokens: 32,
      reasoningEffort: 'auto',
      timeoutMs: 20000
    });
    return {
      ok: true,
      provider: runtimeConfig.provider,
      model: res.model || runtimeConfig.model,
      latencyMs: Date.now() - start,
      reply: res.text.trim()
    };
  } catch (err) {
    return {
      ok: false,
      provider: runtimeConfig.provider,
      model: runtimeConfig.model,
      latencyMs: Date.now() - start,
      reply: '',
      error: err.message
    };
  }
}
