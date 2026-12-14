/**
 * 多服务商现代化 AI 调用层：支持 OpenAI 兼容、Anthropic、Gemini 三大协议的同步补全、SSE 流式输出、在线模型拉取与连通探测。
 * 遵循现代推理与旗舰模型规范：默认不发送过时的 temperature 与人工输出截断限制，以 contextWindow / reasoningEffort 与 AbortSignal 为核心控制面。
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { sanitizeSecretText } from '../db/schema.mjs';

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254'
]);

/**
 * 判断 IP 地址是否属于云元数据服务、内网保留段、回环或链路本地地址。
 *
 * @param {string} rawIp IPv4 或 IPv6 字符串
 * @returns {{ metadata: boolean, privateOrLoopback: boolean }} 分类结果
 */
function classifyIpAddress(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (ip === '169.254.169.254' || ip === '169.254.170.2' || ip === '100.100.100.200' || ip === 'fd00:ec2::254') {
    return { metadata: true, privateOrLoopback: true };
  }
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    const privateOrLoopback = a === 0 || a === 10 || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19))
      || a >= 224;
    return { metadata: false, privateOrLoopback };
  }
  if (v === 6) {
    if (ip.startsWith('::ffff:')) {
      return classifyIpAddress(ip.slice(7));
    }
    const privateOrLoopback = ip === '::' || ip === '::1'
      || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')
      || ip.startsWith('ff');
    return { metadata: false, privateOrLoopback };
  }
  return { metadata: false, privateOrLoopback: false };
}

/**
 * 校验 AI 上游 Base URL 的协议合法性与网络安全边界（拦截云元数据及公网模式下的内网 SSRF）。
 *
 * @param {string} rawUrl 待校验 URL
 * @param {{ allowPrivate?: boolean, requireDnsResolution?: boolean }} [options] 校验选项
 * @returns {Promise<URL>} 解析后的安全 URL
 */
export async function validateAiUpstreamUrl(rawUrl, { allowPrivate = true, requireDnsResolution = true } = {}) {
  const input = String(rawUrl || '').trim();
  if (!input) {
    throw new Error('AI 服务配置缺少 Base URL');
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`AI 服务 Base URL 格式无效: ${input}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('AI 服务 Base URL 不允许包含用户名或密码');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`不支持的 AI 上游协议: ${parsed.protocol}`);
  }
  if (!allowPrivate && parsed.protocol !== 'https:') {
    const err = new Error('公网云端模式仅允许 HTTPS 协议的自定义 AI 上游地址');
    err.statusCode = 400;
    throw err;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_METADATA_HOSTS.has(host)) {
    const err = new Error('出于安全限制，禁止访问云元数据服务地址');
    err.statusCode = 400;
    throw err;
  }
  if (isIP(host)) {
    const info = classifyIpAddress(host);
    if (info.metadata) {
      const err = new Error('出于安全限制，禁止访问云元数据 IP 地址');
      err.statusCode = 400;
      throw err;
    }
    if (!allowPrivate && info.privateOrLoopback) {
      const err = new Error('公网云端模式禁止普通用户将 AI 上游指向内网或本机回环地址');
      err.statusCode = 400;
      throw err;
    }
    return parsed;
  }
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))) {
    const err = new Error('公网云端模式禁止普通用户将 AI 上游指向本机或内网域名');
    err.statusCode = 400;
    throw err;
  }
  if (!allowPrivate) {
    let records = [];
    try {
      records = await lookup(host, { all: true });
    } catch {
      if (requireDnsResolution) {
        const err = new Error(`无法解析自定义 AI 上游域名: ${host}`);
        err.statusCode = 400;
        throw err;
      }
      return parsed;
    }
    for (const rec of records) {
      const info = classifyIpAddress(rec.address);
      if (info.metadata || info.privateOrLoopback) {
        const err = new Error(`自定义 AI 上游域名解析到受限内网或元数据地址 (${host})，已拦截`);
        err.statusCode = 400;
        throw err;
      }
    }
  }
  return parsed;
}

export const CONTEXT_WINDOW_PRESETS = [
  { id: '1m', label: '1M', tokens: 1048576, note: '超长上下文（DeepSeek / Gemini / GPT-4.1+ / Qwen-Long 等）' },
  { id: '512k', label: '512K', tokens: 524288, note: '长文档与全量历史验卦参考' },
  { id: '256k', label: '256K', tokens: 262144, note: '高容量主流旗舰档位' },
  { id: '128k', label: '128K', tokens: 131072, note: '标准现代主流档位（Kimi / GLM / 通义千问 等）' },
  { id: '64k', label: '64K', tokens: 65536, note: '轻量高速或中小型模型' },
  { id: '32k', label: '32K', tokens: 32768, note: '本地 Ollama / 紧凑窗口' }
];

export const REASONING_EFFORT_PRESETS = [
  { id: 'auto', label: 'auto', note: '跟随服务商默认思考策略，不额外下发参数' },
  { id: 'off', label: 'off', note: '关闭深度思考直出结果（DeepSeek 下发 thinking.disabled，Gemini 用最低 128 预算）' },
  { id: 'low', label: 'low', note: '快速响应、简洁直断' },
  { id: 'medium', label: 'medium', note: '均衡推理；DeepSeek 按官方映射下发 high' },
  { id: 'high', label: 'high', note: '充分推演动变、飞伏与应期' },
  { id: 'max', label: 'max', note: '最深度思考（DeepSeek 原样透传；Gemini 用最高预算；其余 OpenAI 兼容端点降为 high）' }
];

export const PROVIDER_PRESETS = {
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

const VALID_REASONING_EFFORTS = new Set(['auto', 'off', 'low', 'medium', 'high', 'max']);
// gemini-2.5-pro 不接受 thinkingBudget 0（下限 128），off 统一用最低预算避免 400
const GEMINI_THINKING_BUDGET = { off: 128, low: 1024, medium: 4096, high: 16384, max: 24576 };

/**
 * 将原始配置按服务商预设补齐协议类型、默认地址与现代化模型参数（上下文窗口、思考深度）。
 *
 * @param {object} raw 原始 AI 配置对象
 * @returns {object} 归一化后的运行时配置
 */
function normalizeRuntimeConfig(raw) {
  const provider = String(raw.provider || 'custom').trim();
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;

  let parsedCtx = null;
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
  const contextWindow = parsedCtx && parsedCtx > 0 ? parsedCtx : (preset.defaultContextWindow ?? 1048576);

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
    reasoningEffort,
    isActive: Boolean(raw.isActive),
    isGlobal: Boolean(raw.isGlobal),
    isManaged: Boolean(raw.isManaged || raw.isGlobal),
    source: raw.source || (raw.isManaged || raw.isGlobal ? 'managed' : 'personal')
  };
}

/**
 * 解析当前生效的 AI 服务配置：优先使用请求覆盖（支持配置 ID 或完整对象），其次读取数据库激活配置，最后回退至环境变量。
 * 命中管理员托管配置时强制锁定库中服务商、协议、端点地址与密钥，禁止调用方覆盖或重定向；强制托管模式下忽略个人配置与环境变量。
 *
 * @param {object|null} db createDatabase() 返回的数据库实例
 * @param {object|number|string} [overrideConfig] 可选单次调用覆盖配置或配置 ID
 * @returns {object|null} 归一化后的可用配置（含明文密钥），未配置时返回 null
 */
export function resolveActiveAiConfig(db, overrideConfig) {
  const forceManaged = Boolean(db?.isForceManaged?.());
  if (overrideConfig !== undefined && overrideConfig !== null) {
    if (typeof overrideConfig === 'number' || typeof overrideConfig === 'string') {
      const byId = db?.getAiConfigById(Number(overrideConfig), { includeSecret: true });
      if (!byId) return null;
      if (forceManaged && !byId.isManaged && !byId.isGlobal) return null;
      return normalizeRuntimeConfig(byId);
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

      if (storedWithSecret && (storedWithSecret.isManaged || storedWithSecret.isGlobal)) {
        return normalizeRuntimeConfig({
          ...storedWithSecret,
          ...(overrideConfig.reasoningEffort !== undefined ? { reasoningEffort: overrideConfig.reasoningEffort } : {})
        });
      }

      if (forceManaged) {
        return null;
      }

      const incomingKey = String(overrideConfig.apiKey || '').trim();
      const useStoredKey = (!incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey)) && storedWithSecret;

      if (overrideConfig.provider || overrideConfig.baseUrl || overrideConfig.model) {
        // 复用库中密钥时禁止覆盖 address/provider/protocol，否则调用方可把存储密钥引到任意端点
        let overrides = overrideConfig;
        if (useStoredKey) {
          overrides = {};
          for (const field of ['model', 'name', 'contextWindow', 'reasoningEffort']) {
            if (overrideConfig[field] !== undefined) overrides[field] = overrideConfig[field];
          }
        }
        return normalizeRuntimeConfig({
          ...(storedWithSecret || {}),
          ...overrides,
          id: refId ?? storedWithSecret?.id ?? null,
          apiKey: useStoredKey ? storedWithSecret.apiKey : incomingKey,
          source: 'personal',
          isGlobal: false,
          isManaged: false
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
  if (forceManaged) {
    return null;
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
      reasoningEffort: process.env.YIJING_AI_REASONING_EFFORT,
      isActive: true,
      source: 'env',
      isGlobal: false,
      isManaged: false
    });
  }

  return null;
}

/**
 * 依据协议类型构造对应服务商的现代化请求 URL、请求头与请求体（不发送 temperature，OpenAI/Gemini 不发送人为输出截断参数，仅 Anthropic 按协议规范自动填充必填 max_tokens）。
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
    omitReasoningEffort = false,
    omitStreamOptions = false,
    _internalProbeLimit
  } = options;
  const effortCandidate = String(options.reasoningEffort || runtimeConfig.reasoningEffort || 'auto').trim().toLowerCase();
  const reasoningEffort = VALID_REASONING_EFFORTS.has(effortCandidate) ? effortCandidate : 'auto';
  const cleanBase = runtimeConfig.baseUrl.replace(/\/+$/, '');

  if (runtimeConfig.protocol === 'anthropic') {
    const url = /\/messages$/.test(cleanBase)
      ? cleanBase
      : (/\/v1$/i.test(cleanBase) ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`);
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01'
    };
    if (runtimeConfig.apiKey) headers['x-api-key'] = runtimeConfig.apiKey;
    const protocolMaxTokens = Number(_internalProbeLimit) > 0 ? Math.round(Number(_internalProbeLimit)) : 16384;
    const body = {
      model: runtimeConfig.model,
      max_tokens: protocolMaxTokens,
      messages: messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') }))
    };
    if (systemPrompt) body.system = systemPrompt;
    if (stream) {
    body.stream = true;
    if (!omitStreamOptions) {
      body.stream_options = { include_usage: true };
    }
  }
    return { url, headers, body, sentReasoningControl: false };
  }

  if (runtimeConfig.protocol === 'gemini') {
    const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const sep = action.includes('?') ? '&' : '?';
    const keyQuery = runtimeConfig.apiKey ? `${sep}key=${encodeURIComponent(runtimeConfig.apiKey)}` : '';
    const url = `${cleanBase}/models/${encodeURIComponent(runtimeConfig.model)}:${action}${keyQuery}`;
    const generationConfig = {};
    let sentReasoningControl = false;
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

  // OpenAI 兼容协议：省略 temperature 与 max_tokens，按需透传 reasoning_effort
  const url = /\/chat\/completions$/.test(cleanBase)
    ? cleanBase
    : (/^https?:\/\/[^/]+$/i.test(cleanBase) ? `${cleanBase}/v1/chat/completions` : `${cleanBase}/chat/completions`);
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
  let sentReasoningControl = false;
  if (!omitReasoningEffort && reasoningEffort !== 'auto') {
    if (runtimeConfig.provider === 'deepseek') {
      // DeepSeek V4 把开关和强度分开控制：thinking.type 控制是否思考，reasoning_effort 只取 low|high|max
      body.thinking = { type: reasoningEffort === 'off' ? 'disabled' : 'enabled' };
      sentReasoningControl = true;
      if (reasoningEffort !== 'off') body.reasoning_effort = reasoningEffort === 'medium' ? 'high' : reasoningEffort;
    } else if (reasoningEffort !== 'off') {
      // 其余 OpenAI 兼容端点只认 low|medium|high，max 降级为 high、off 只能省略参数
      body.reasoning_effort = reasoningEffort === 'max' ? 'high' : reasoningEffort;
      sentReasoningControl = true;
    }
  }
  if (stream) {
    body.stream = true;
    if (!omitStreamOptions) {
      body.stream_options = { include_usage: true };
    }
  }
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
 * @param {string} [options.reasoningEffort] 思考深度（auto / off / low / medium / high / max）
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
  await validateAiUpstreamUrl(runtimeConfig.baseUrl, { allowPrivate: options.allowPrivate ?? true });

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
      redirect: 'error',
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
    throw new Error(`AI 服务请求失败 (HTTP ${res.status}): ${sanitizeSecretText(rawText).slice(0, 300)}`);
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
 * @param {string} [options.reasoningEffort] 思考深度（auto / off / low / medium / high / max）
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
  await validateAiUpstreamUrl(runtimeConfig.baseUrl, { allowPrivate: options.allowPrivate ?? true });

  const timeoutMs = options.timeoutMs ?? 120000;
  let omitReasoningEffort = false;
  let omitStreamOptions = false;
  let res;
  let errText = '';

  for (let attempt = 0; attempt < 3; attempt++) {
    const reqSpec = buildProtocolRequest(runtimeConfig, { ...options, omitReasoningEffort, omitStreamOptions }, true);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
    res = await fetch(reqSpec.url, {
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      redirect: 'error',
      signal
    });
    if (res.ok) break;
    errText = await res.text();
    let retried = false;
    if (res.status === 400 && !omitStreamOptions && /stream_options/i.test(errText)) {
      omitStreamOptions = true;
      retried = true;
    } else if (res.status === 400 && reqSpec.sentReasoningControl && !omitReasoningEffort) {
      omitReasoningEffort = true;
      retried = true;
    } else if (res.status === 400 && !omitStreamOptions && runtimeConfig.protocol === 'openai') {
      omitStreamOptions = true;
      retried = true;
    }
    if (retried) continue;
    break;
  }

  if (!res.ok) {
    throw new Error(`AI 流式请求失败 (HTTP ${res.status}): ${sanitizeSecretText(errText).slice(0, 300)}`);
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

    if (chunk.error || chunk.type === 'error') {
      const errDetail = chunk.error?.message || chunk.error || chunk.message || 'AI 流式上游返回错误';
      throw new Error(sanitizeSecretText(typeof errDetail === 'string' ? errDetail : JSON.stringify(errDetail)).slice(0, 300));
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

  if (!fullText.trim()) {
    throw new Error('AI 流式响应未返回有效内容');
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
    await validateAiUpstreamUrl(cleanBase, { allowPrivate: true });
    if (runtimeConfig.protocol === 'gemini') {
      const keyQuery = runtimeConfig.apiKey ? `?key=${encodeURIComponent(runtimeConfig.apiKey)}` : '';
      const res = await fetch(`${cleanBase}/models${keyQuery}`, { redirect: 'error', signal: AbortSignal.timeout(12000) });
      if (!res.ok) {
        const text = await res.text();
        return { ok: false, models: fallbackModels, source: 'preset', error: `Gemini 模型拉取失败 (HTTP ${res.status}): ${sanitizeSecretText(text).slice(0, 180)}` };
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
        redirect: 'error',
        signal: AbortSignal.timeout(12000)
      });
      if (!res.ok) {
        const text = await res.text();
        return { ok: true, models: fallbackModels, source: 'preset', error: `Anthropic 远端拉取失败 (HTTP ${res.status})，已回退预设推荐列表: ${sanitizeSecretText(text).slice(0, 140)}` };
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
      const res = await fetch(`${apiBase}/models`, { headers, redirect: 'error', signal: AbortSignal.timeout(12000) });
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
      const tagRes = await fetch(`${ollamaRoot}/api/tags`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (tagRes.ok) {
        const tagData = await tagRes.json();
        const models = dedupeModels((Array.isArray(tagData.models) ? tagData.models : []).map((m) => m.name || m.model));
        if (models.length > 0) {
          return { ok: true, models, source: 'remote' };
        }
      }
    }

    return { ok: false, models: fallbackModels, source: 'preset', error: `拉取模型列表失败（${sanitizeSecretText(lastError)}）` };
  } catch (err) {
    return { ok: false, models: fallbackModels, source: 'preset', error: `拉取模型列表失败（${sanitizeSecretText(err.message)}）` };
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
      _internalProbeLimit: 64,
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
      error: sanitizeSecretText(err.message)
    };
  }
}
