/**
 * 多服务商 AI 调用层：支持 OpenAI 兼容、Anthropic、Gemini 三大协议的同步补全、SSE 流式输出与连通探测。
 */

export const PROVIDER_PRESETS = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresApiKey: true,
    description: 'DeepSeek 官方 API（OpenAI 兼容协议）'
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresApiKey: true,
    description: 'OpenAI Chat Completions 官方接口'
  },
  qwen: {
    id: 'qwen',
    name: '通义千问 (DashScope)',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    requiresApiKey: true,
    description: '阿里云百炼通义千问 OpenAI 兼容接口'
  },
  zhipu: {
    id: 'zhipu',
    name: '智谱 GLM',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    requiresApiKey: true,
    description: '智谱开放平台 GLM 系列接口'
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi (Moonshot)',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    requiresApiKey: true,
    description: '月之暗面 Kimi OpenAI 兼容接口'
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama 本地模型',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:14b',
    requiresApiKey: false,
    description: '本机 Ollama 服务（无需 API Key）'
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-3-5-sonnet-20241022',
    requiresApiKey: true,
    description: 'Anthropic Messages API (/v1/messages)'
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.0-flash',
    requiresApiKey: true,
    description: 'Google Gemini generateContent API'
  },
  custom: {
    id: 'custom',
    name: '自定义 OpenAI 兼容',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'default',
    requiresApiKey: false,
    description: '任意 OpenAI Chat Completions 兼容端点（OneAPI / vLLM / 私有网关）'
  },
  'local-rule': {
    id: 'local-rule',
    name: '本地正统规则引擎（离线）',
    protocol: 'local-rule',
    baseUrl: '',
    defaultModel: 'classical-rule-engine',
    requiresApiKey: false,
    description: '离线零依赖模式，基于当前激活策略权重与古籍规则生成深度解卦'
  }
};

/**
 * 将原始配置按服务商预设补齐协议类型、默认地址与模型参数。
 *
 * @param {object} raw 原始 AI 配置对象
 * @returns {object} 归一化后的运行时配置
 */
function normalizeRuntimeConfig(raw) {
  const provider = String(raw.provider || 'custom').trim();
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;
  return {
    id: raw.id ?? null,
    name: raw.name || preset.name,
    provider,
    protocol: raw.protocol || preset.protocol,
    baseUrl: String(raw.baseUrl || preset.baseUrl || '').trim(),
    apiKey: String(raw.apiKey || '').trim(),
    model: String(raw.model || preset.defaultModel || '').trim(),
    temperature: Number.isFinite(Number(raw.temperature)) ? Number(raw.temperature) : 0.4,
    maxTokens: Number.isFinite(Number(raw.maxTokens)) ? Number(raw.maxTokens) : 2200,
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
      const stored = overrideConfig.id && db
        ? db.getAiConfigById(overrideConfig.id, { includeSecret: true })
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
      temperature: process.env.YIJING_AI_TEMPERATURE ? Number(process.env.YIJING_AI_TEMPERATURE) : 0.4,
      maxTokens: process.env.YIJING_AI_MAX_TOKENS ? Number(process.env.YIJING_AI_MAX_TOKENS) : 2200,
      isActive: true
    });
  }

  return null;
}

/**
 * 依据协议类型构造对应服务商的请求 URL、请求头与请求体。
 *
 * @param {object} runtimeConfig 归一化后的 AI 配置
 * @param {object} options 调用参数
 * @param {boolean} stream 是否开启流式输出
 * @returns {{ url: string, headers: Record<string, string>, body: object }} HTTP 请求参数
 */
function buildProtocolRequest(runtimeConfig, options, stream) {
  const {
    systemPrompt = '',
    messages = [],
    temperature = runtimeConfig.temperature,
    maxTokens = runtimeConfig.maxTokens,
    responseFormatJson = false
  } = options;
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
      max_tokens: maxTokens,
      temperature,
      messages: messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') }))
    };
    if (systemPrompt) body.system = systemPrompt;
    if (stream) body.stream = true;
    return { url, headers, body };
  }

  if (runtimeConfig.protocol === 'gemini') {
    const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const sep = action.includes('?') ? '&' : '?';
    const keyQuery = runtimeConfig.apiKey ? `${sep}key=${encodeURIComponent(runtimeConfig.apiKey)}` : '';
    const url = `${cleanBase}/models/${encodeURIComponent(runtimeConfig.model)}:${action}${keyQuery}`;
    const generationConfig = { temperature, maxOutputTokens: maxTokens };
    if (responseFormatJson && !stream) {
      generationConfig.responseMimeType = 'application/json';
    }
    const body = {
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(m.content || '') }]
      })),
      generationConfig
    };
    if (systemPrompt) {
      body.systemInstruction = { parts: [{ text: systemPrompt }] };
    }
    return { url, headers: { 'Content-Type': 'application/json' }, body };
  }

  // OpenAI 兼容协议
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
    messages: fullMessages,
    temperature,
    max_tokens: maxTokens
  };
  if (stream) body.stream = true;
  if (responseFormatJson && !stream) {
    body.response_format = { type: 'json_object' };
  }
  return { url, headers, body };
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
 * 发起同步 AI 对话补全请求（支持 OpenAI 兼容、Anthropic、Gemini 协议）。
 *
 * @param {object} config AI 服务配置对象
 * @param {object} options 调用参数
 * @param {string} [options.systemPrompt] 系统提示词
 * @param {Array<{ role: string, content: string }>} options.messages 对话消息数组
 * @param {number} [options.temperature] 采样温度
 * @param {number} [options.maxTokens] 最大输出 token
 * @param {boolean} [options.responseFormatJson] 是否要求输出 JSON 对象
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
  const sendOnce = async (useJsonFormat) => {
    const reqSpec = buildProtocolRequest(runtimeConfig, { ...options, responseFormatJson: useJsonFormat }, false);
    const res = await fetch(reqSpec.url, {
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const rawText = await res.text();
    return { res, rawText };
  };

  let { res, rawText } = await sendOnce(Boolean(options.responseFormatJson));
  if (!res.ok && res.status === 400 && options.responseFormatJson && runtimeConfig.protocol === 'openai' && /response_format/i.test(rawText)) {
    ({ res, rawText } = await sendOnce(false));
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
 * 发起 SSE 流式 AI 对话补全请求，实时按文本增量回调 onDelta 并返回最终完整文本与用量。
 *
 * @param {object} config AI 服务配置对象
 * @param {object} options 调用参数
 * @param {string} [options.systemPrompt] 系统提示词
 * @param {Array<{ role: string, content: string }>} options.messages 对话消息数组
 * @param {number} [options.temperature] 采样温度
 * @param {number} [options.maxTokens] 最大输出 token
 * @param {(delta: string) => void} [options.onDelta] 增量文本回调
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

  const reqSpec = buildProtocolRequest(runtimeConfig, options, true);
  const res = await fetch(reqSpec.url, {
    method: 'POST',
    headers: reqSpec.headers,
    body: JSON.stringify(reqSpec.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 120000)
  });

  if (!res.ok) {
    const errText = await res.text();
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

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) handleSseLine(line);
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split(/\r?\n/)) handleSseLine(line);
  }

  return {
    text: fullText,
    usage,
    model: resolvedModel,
    provider: runtimeConfig.provider
  };
}

/**
 * 发送极简健康探测请求以验证 AI 服务连通性、密钥有效性与响应延迟。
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
      temperature: 0,
      maxTokens: 32,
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
