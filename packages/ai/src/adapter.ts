/**
 * Multi-provider AI protocol builder, SSE parser emitting `@yijing/contracts` `AiSseEvent`,
 * automatic 400 fallback retry, model discovery, and connectivity probe via pluggable `HttpTransport`.
 */
import {
  isSafeEndpointUrl,
  type AiConnectionTestResult,
  type AiProvider,
  type AiSseEvent,
  type AiUsageTokens,
  type ReasoningEffort
} from '@yijing/contracts';
import {
  normalizeAiRuntimeConfig,
  PROVIDER_PRESETS,
  sanitizeSecretText,
  type AiProtocol,
  type AiRuntimeConfig,
  type AiRuntimeConfigInput
} from './presets.js';
import { createFetchTransport, type HttpTransport } from './transport.js';

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiCallOptions {
  systemPrompt?: string;
  messages: AiChatMessage[];
  reasoningEffort?: ReasoningEffort;
  responseFormatJson?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  transport?: HttpTransport;
  /** Optional host-provided URL safety validator (e.g. Node DNS SSRF check on server). */
  validateUrl?: (url: string) => Promise<void> | void;
  /** Internal probe limit for Anthropic's required `max_tokens` field during connection tests. */
  _internalProbeLimit?: number;
}

export interface AiStreamOptions extends AiCallOptions {
  onDelta?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onEvent?: (event: Extract<AiSseEvent, { type: 'delta' | 'reasoning' }>) => void;
}

export interface AiCompletionResult {
  text: string;
  reasoning: string;
  usage: AiUsageTokens | null;
  model: string;
  provider: AiProvider;
}

export interface BuiltProtocolRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  sentReasoningControl: boolean;
}

export interface ProviderModelsFetchResult {
  ok: boolean;
  provider: AiProvider;
  models: string[];
  source: 'remote' | 'preset';
  error?: string;
}

// Gemini 2.5 Pro rejects thinkingBudget 0 (minimum is 128); map `off` to 128 to prevent HTTP 400.
const GEMINI_THINKING_BUDGET: Record<Exclude<ReasoningEffort, 'auto'>, number> = {
  off: 128,
  low: 1024,
  medium: 4096,
  high: 16384,
  max: 24576
};

const VALID_REASONING_EFFORTS = new Set<string>(['auto', 'off', 'low', 'medium', 'high', 'max']);

/**
 * Normalize upstream provider token usage objects (OpenAI, Anthropic, Gemini) into `AiUsageTokens`.
 *
 * @param usage Raw usage object from provider JSON or SSE frame.
 * @returns Normalized `AiUsageTokens` or null.
 */
export function normalizeUsageTokens(usage: unknown): AiUsageTokens | null {
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, unknown>;
  const rawPrompt = u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount;
  const rawCompletion = u.completion_tokens ?? u.output_tokens ?? u.candidatesTokenCount;
  const rawTotal = u.total_tokens ?? u.totalTokenCount;
  const details = (u.completion_tokens_details ?? u.output_tokens_details) as Record<string, unknown> | undefined;
  const rawReasoning = details?.reasoning_tokens ?? u.thoughtsTokenCount ?? u.reasoning_tokens;

  const toInt = (v: unknown): number | null => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  };

  const promptTokens = toInt(rawPrompt);
  const completionTokens = toInt(rawCompletion);
  const totalTokens = toInt(rawTotal) ?? (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null);
  const reasoningTokens = toInt(rawReasoning);
  if (promptTokens === null && completionTokens === null && totalTokens === null && reasoningTokens === null) {
    return null;
  }
  return { promptTokens, completionTokens, totalTokens, reasoningTokens };
}

/**
 * Build provider-specific HTTP request URL, headers, and JSON body.
 * Never sends deprecated `temperature` by default; omits artificial `max_tokens` for OpenAI/Gemini;
 * supports DeepSeek `thinking` + `reasoning_effort`, OpenAI-compat `reasoning_effort`, and Gemini `thinkingConfig`.
 *
 * @param runtimeConfig Normalized AI configuration.
 * @param options Request options and fallback flags.
 * @param stream Whether streaming SSE is requested.
 * @returns Constructed request specification.
 */
export function buildProtocolRequest(
  runtimeConfig: AiRuntimeConfig,
  options: {
    systemPrompt?: string;
    messages?: AiChatMessage[];
    reasoningEffort?: ReasoningEffort;
    responseFormatJson?: boolean;
    omitReasoningEffort?: boolean;
    omitStreamOptions?: boolean;
    _internalProbeLimit?: number;
  },
  stream: boolean
): BuiltProtocolRequest {
  const {
    systemPrompt = '',
    messages = [],
    responseFormatJson = false,
    omitReasoningEffort = false,
    omitStreamOptions = false,
    _internalProbeLimit
  } = options;
  const effortCandidate = String(options.reasoningEffort || runtimeConfig.reasoningEffort || 'auto').trim().toLowerCase();
  const reasoningEffort: ReasoningEffort = VALID_REASONING_EFFORTS.has(effortCandidate)
    ? (effortCandidate as ReasoningEffort)
    : 'auto';
  const cleanBase = runtimeConfig.baseUrl.replace(/\/+$/, '');

  if (runtimeConfig.protocol === 'anthropic') {
    const url = /\/messages$/.test(cleanBase)
      ? cleanBase
      : (/\/v1$/i.test(cleanBase) ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01'
    };
    if (runtimeConfig.apiKey) headers['x-api-key'] = runtimeConfig.apiKey;
    const protocolMaxTokens = Number(_internalProbeLimit) > 0 ? Math.round(Number(_internalProbeLimit)) : 16384;
    const body: Record<string, unknown> = {
      model: runtimeConfig.model,
      max_tokens: protocolMaxTokens,
      messages: messages.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || '')
      }))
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
    const generationConfig: Record<string, unknown> = {};
    let sentReasoningControl = false;
    if (responseFormatJson && !stream) {
      generationConfig.responseMimeType = 'application/json';
    }
    if (!omitReasoningEffort && reasoningEffort !== 'auto') {
      generationConfig.thinkingConfig = { thinkingBudget: GEMINI_THINKING_BUDGET[reasoningEffort] };
      sentReasoningControl = true;
    }
    const body: Record<string, unknown> = {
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

  // OpenAI-compatible protocol: omit deprecated temperature and artificial max_tokens.
  const url = /\/chat\/completions$/.test(cleanBase)
    ? cleanBase
    : (/^https?:\/\/[^/]+$/i.test(cleanBase) ? `${cleanBase}/v1/chat/completions` : `${cleanBase}/chat/completions`);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (runtimeConfig.apiKey) headers.Authorization = `Bearer ${runtimeConfig.apiKey}`;
  const fullMessages: Array<{ role: string; content: string }> = [];
  if (systemPrompt) fullMessages.push({ role: 'system', content: systemPrompt });
  for (const m of messages) {
    fullMessages.push({ role: m.role, content: String(m.content || '') });
  }
  const body: Record<string, unknown> = {
    model: runtimeConfig.model,
    messages: fullMessages
  };
  let sentReasoningControl = false;
  if (!omitReasoningEffort && reasoningEffort !== 'auto') {
    if (runtimeConfig.provider === 'deepseek') {
      body.thinking = { type: reasoningEffort === 'off' ? 'disabled' : 'enabled' };
      sentReasoningControl = true;
      if (reasoningEffort !== 'off') {
        body.reasoning_effort = reasoningEffort === 'medium' ? 'high' : reasoningEffort;
      }
    } else if (reasoningEffort !== 'off') {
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
 * Extract normalized text, optional reasoning content, usage metadata, and model name from non-streaming JSON.
 *
 * @param protocol Provider wire protocol.
 * @param data Parsed response JSON.
 * @param fallbackModel Configured model fallback.
 * @returns Extracted completion parts.
 */
export function parseCompletionJson(
  protocol: AiProtocol,
  data: Record<string, unknown>,
  fallbackModel: string
): { text: string; reasoning: string; usage: AiUsageTokens | null; model: string } {
  if (protocol === 'anthropic') {
    const blocks = Array.isArray(data.content) ? (data.content as Array<Record<string, unknown>>) : [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => String(b.text || '')).join('');
    const reasoning = blocks.filter((b) => b.type === 'thinking').map((b) => String(b.thinking || '')).join('');
    return {
      text,
      reasoning,
      usage: normalizeUsageTokens(data.usage),
      model: String(data.model || fallbackModel)
    };
  }

  if (protocol === 'gemini') {
    const candidates = Array.isArray(data.candidates) ? (data.candidates as Array<Record<string, unknown>>) : [];
    const content = candidates[0]?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? (content.parts as Array<Record<string, unknown>>) : [];
    const text = parts.filter((p) => !p.thought).map((p) => String(p.text || '')).join('');
    const reasoning = parts.filter((p) => Boolean(p.thought)).map((p) => String(p.text || '')).join('');
    return {
      text,
      reasoning,
      usage: normalizeUsageTokens(data.usageMetadata),
      model: String(data.modelVersion || fallbackModel)
    };
  }

  const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
  const message = choices[0]?.message as Record<string, unknown> | undefined;
  const content = message?.content;
  const text = Array.isArray(content)
    ? content.map((p) => (typeof p === 'string' ? p : String((p as Record<string, unknown>)?.text || ''))).join('')
    : String(content || '');
  const reasoning = String(message?.reasoning_content ?? message?.reasoning ?? '');
  return {
    text,
    reasoning,
    usage: normalizeUsageTokens(data.usage),
    model: String(data.model || fallbackModel)
  };
}

/**
 * Parse a stream of UTF-8 SSE text chunks from OpenAI-compatible, Anthropic, or Gemini endpoints
 * into normalized `@yijing/contracts` `AiSseEvent` frames (`delta` | `reasoning`), returning the final
 * accumulated text, reasoning, usage, and model name as the generator return value.
 *
 * @param protocol Provider wire protocol.
 * @param chunks Async iterable of decoded UTF-8 chunks.
 * @param fallbackModel Fallback model identifier if omitted in SSE payloads.
 * @returns AsyncGenerator yielding `delta`/`reasoning` events and returning completion totals.
 */
export async function* parseSseStream(
  protocol: AiProtocol,
  chunks: AsyncIterable<string>,
  fallbackModel: string
): AsyncGenerator<
  Extract<AiSseEvent, { type: 'delta' | 'reasoning' }>,
  { text: string; reasoning: string; usage: AiUsageTokens | null; model: string }
> {
  let buffer = '';
  let fullText = '';
  let fullReasoning = '';
  let rawUsage: Record<string, unknown> | null = null;
  let resolvedModel = fallbackModel;

  const parseLine = (rawLine: string): Array<Extract<AiSseEvent, { type: 'delta' | 'reasoning' }>> => {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) return [];
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return [];

    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return [];
    }

    if (chunk.error || chunk.type === 'error') {
      const errObj = chunk.error as Record<string, unknown> | string | undefined;
      const errDetail = (typeof errObj === 'object' && errObj ? errObj.message : errObj)
        || chunk.message
        || 'AI 流式上游返回错误';
      throw new Error(
        sanitizeSecretText(typeof errDetail === 'string' ? errDetail : JSON.stringify(errDetail)).slice(0, 300)
      );
    }

    if (typeof chunk.model === 'string' && chunk.model) resolvedModel = chunk.model;
    if (typeof chunk.modelVersion === 'string' && chunk.modelVersion) resolvedModel = chunk.modelVersion;

    const events: Array<Extract<AiSseEvent, { type: 'delta' | 'reasoning' }>> = [];
    if (protocol === 'anthropic') {
      const deltaObj = chunk.delta as Record<string, unknown> | undefined;
      if (chunk.type === 'content_block_delta' && deltaObj) {
        if (typeof deltaObj.thinking === 'string' && deltaObj.thinking) {
          fullReasoning += deltaObj.thinking;
          events.push({ type: 'reasoning', text: deltaObj.thinking });
        }
        if (typeof deltaObj.text === 'string' && deltaObj.text) {
          fullText += deltaObj.text;
          events.push({ type: 'delta', text: deltaObj.text });
        }
      }
      const msg = chunk.message as Record<string, unknown> | undefined;
      if (msg?.usage && typeof msg.usage === 'object') {
        rawUsage = { ...(rawUsage || {}), ...(msg.usage as Record<string, unknown>) };
      }
      if (chunk.usage && typeof chunk.usage === 'object') {
        rawUsage = { ...(rawUsage || {}), ...(chunk.usage as Record<string, unknown>) };
      }
    } else if (protocol === 'gemini') {
      const candidates = Array.isArray(chunk.candidates) ? (chunk.candidates as Array<Record<string, unknown>>) : [];
      const content = candidates[0]?.content as Record<string, unknown> | undefined;
      const parts = Array.isArray(content?.parts) ? (content.parts as Array<Record<string, unknown>>) : [];
      for (const p of parts) {
        const piece = String(p.text || '');
        if (!piece) continue;
        if (p.thought) {
          fullReasoning += piece;
          events.push({ type: 'reasoning', text: piece });
        } else {
          fullText += piece;
          events.push({ type: 'delta', text: piece });
        }
      }
      if (chunk.usageMetadata && typeof chunk.usageMetadata === 'object') {
        rawUsage = chunk.usageMetadata as Record<string, unknown>;
      }
    } else {
      const choices = Array.isArray(chunk.choices) ? (chunk.choices as Array<Record<string, unknown>>) : [];
      const choice = choices[0];
      const deltaObj = (choice?.delta ?? choice?.message) as Record<string, unknown> | undefined;
      const reasoningPiece = String(deltaObj?.reasoning_content ?? deltaObj?.reasoning ?? '');
      if (reasoningPiece) {
        fullReasoning += reasoningPiece;
        events.push({ type: 'reasoning', text: reasoningPiece });
      }
      const contentPiece = deltaObj?.content;
      const textPiece = Array.isArray(contentPiece)
        ? contentPiece.map((p) => (typeof p === 'string' ? p : String((p as Record<string, unknown>)?.text || ''))).join('')
        : String(contentPiece ?? '');
      if (textPiece) {
        fullText += textPiece;
        events.push({ type: 'delta', text: textPiece });
      }
      if (chunk.usage && typeof chunk.usage === 'object') {
        rawUsage = chunk.usage as Record<string, unknown>;
      }
    }
    return events;
  };

  for await (const piece of chunks) {
    buffer += piece;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      for (const ev of parseLine(line)) yield ev;
    }
  }
  if (buffer.trim()) {
    for (const line of buffer.split(/\r?\n/)) {
      for (const ev of parseLine(line)) yield ev;
    }
  }

  return {
    text: fullText,
    reasoning: fullReasoning,
    usage: normalizeUsageTokens(rawUsage),
    model: resolvedModel
  };
}

async function assertEndpointSafe(baseUrl: string, validateUrl?: (url: string) => Promise<void> | void): Promise<void> {
  if (!baseUrl) {
    throw new Error('AI 服务配置缺少 Base URL');
  }
  if (!isSafeEndpointUrl(baseUrl, false)) {
    throw new Error(`AI 服务 Base URL 非法或命中安全限制: ${sanitizeSecretText(baseUrl)}`);
  }
  if (validateUrl) {
    await validateUrl(baseUrl);
  }
}

/**
 * Execute a non-streaming AI chat completion through the pluggable `HttpTransport` with automatic
 * HTTP 400 fallback retry when upstream rejects `reasoning_effort`, `thinking`, or `response_format`.
 *
 * @param config Raw or normalized AI provider configuration.
 * @param options Prompt, messages, reasoning effort, transport, and AbortSignal options.
 * @returns Completion text, optional reasoning trace, normalized usage, model, and provider.
 */
export async function callAiCompletion(
  config: AiRuntimeConfigInput,
  options: AiCallOptions
): Promise<AiCompletionResult> {
  const runtimeConfig = normalizeAiRuntimeConfig(config);
  if (runtimeConfig.protocol === 'local-rule') {
    throw new Error('local-rule 为本地离线规则引擎，请通过本地规则推演通道调用');
  }
  await assertEndpointSafe(runtimeConfig.baseUrl, options.validateUrl);

  const transport = options.transport ?? createFetchTransport();
  const timeoutMs = options.timeoutMs ?? 90000;
  let useJsonFormat = Boolean(options.responseFormatJson);
  let omitReasoningEffort = false;
  let lastStatus = 0;
  let rawText = '';

  for (let attempt = 0; attempt < 3; attempt++) {
    const reqSpec = buildProtocolRequest(
      runtimeConfig,
      { ...options, responseFormatJson: useJsonFormat, omitReasoningEffort },
      false
    );
    const res = await transport.request({
      url: reqSpec.url,
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal: options.signal,
      timeoutMs
    });
    lastStatus = res.status;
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

  if (lastStatus < 200 || lastStatus >= 300) {
    throw new Error(`AI 服务请求失败 (HTTP ${lastStatus}): ${sanitizeSecretText(rawText).slice(0, 300)}`);
  }

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    throw new Error(`AI 服务返回非 JSON 响应: ${sanitizeSecretText(rawText).slice(0, 200)}`);
  }

  const parsed = parseCompletionJson(runtimeConfig.protocol, data, runtimeConfig.model);
  return {
    text: parsed.text,
    reasoning: parsed.reasoning,
    usage: parsed.usage,
    model: parsed.model,
    provider: runtimeConfig.provider
  };
}

/**
 * Execute a streaming SSE AI completion through the pluggable `HttpTransport`, emitting incremental
 * `delta` and `reasoning` events with HTTP 400 automatic fallback retry (`stream_options` / `reasoning_effort`).
 *
 * @param config Raw or normalized AI provider configuration.
 * @param options Streaming prompt, callbacks, transport, and AbortSignal options.
 * @returns Full completion text, reasoning trace, normalized usage, model, and provider.
 */
export async function streamAiCompletion(
  config: AiRuntimeConfigInput,
  options: AiStreamOptions
): Promise<AiCompletionResult> {
  const runtimeConfig = normalizeAiRuntimeConfig(config);
  if (runtimeConfig.protocol === 'local-rule') {
    throw new Error('local-rule 为本地离线规则引擎，请通过本地规则推演通道调用');
  }
  await assertEndpointSafe(runtimeConfig.baseUrl, options.validateUrl);

  const transport = options.transport ?? createFetchTransport();
  const timeoutMs = options.timeoutMs ?? 120000;
  let omitReasoningEffort = false;
  let omitStreamOptions = false;
  let streamRes = null;
  let errText = '';

  for (let attempt = 0; attempt < 3; attempt++) {
    const reqSpec = buildProtocolRequest(
      runtimeConfig,
      { ...options, omitReasoningEffort, omitStreamOptions },
      true
    );
    streamRes = await transport.stream({
      url: reqSpec.url,
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal: options.signal,
      timeoutMs
    });
    if (streamRes.ok) break;
    errText = await streamRes.text();
    let retried = false;
    if (streamRes.status === 400 && !omitStreamOptions && /stream_options/i.test(errText)) {
      omitStreamOptions = true;
      retried = true;
    } else if (streamRes.status === 400 && reqSpec.sentReasoningControl && !omitReasoningEffort) {
      omitReasoningEffort = true;
      retried = true;
    } else if (streamRes.status === 400 && !omitStreamOptions && runtimeConfig.protocol === 'openai') {
      omitStreamOptions = true;
      retried = true;
    }
    if (!retried) break;
  }

  if (!streamRes || !streamRes.ok) {
    throw new Error(`AI 流式请求失败 (HTTP ${streamRes?.status ?? 0}): ${sanitizeSecretText(errText).slice(0, 300)}`);
  }

  const contentType =
    Object.entries(streamRes.headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1] || '';
  if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    const data = JSON.parse(await streamRes.text()) as Record<string, unknown>;
    const parsed = parseCompletionJson(runtimeConfig.protocol, data, runtimeConfig.model);
    if (parsed.reasoning) {
      options.onReasoning?.(parsed.reasoning);
      options.onEvent?.({ type: 'reasoning', text: parsed.reasoning });
    }
    if (parsed.text) {
      options.onDelta?.(parsed.text);
      options.onEvent?.({ type: 'delta', text: parsed.text });
    }
    return {
      text: parsed.text,
      reasoning: parsed.reasoning,
      usage: parsed.usage,
      model: parsed.model,
      provider: runtimeConfig.provider
    };
  }

  const gen = parseSseStream(runtimeConfig.protocol, streamRes.stream(), runtimeConfig.model);
  let next = await gen.next();
  while (!next.done) {
    const ev = next.value;
    if (ev.type === 'delta') options.onDelta?.(ev.text);
    else options.onReasoning?.(ev.text);
    options.onEvent?.(ev);
    next = await gen.next();
  }
  const final = next.value;
  if (!final.text.trim()) {
    throw new Error('AI 流式响应未返回有效内容');
  }
  return {
    text: final.text,
    reasoning: final.reasoning,
    usage: final.usage,
    model: final.model,
    provider: runtimeConfig.provider
  };
}

/**
 * Discover available model IDs from an upstream provider (`/models`, Ollama `/api/tags`, Gemini `/models`, Anthropic `/v1/models`),
 * falling back to curated preset recommendations on network failure.
 *
 * @param config Provider configuration to query.
 * @param options Optional transport, AbortSignal, and URL validator.
 * @returns Model list and discovery source.
 */
export async function fetchProviderModels(
  config: AiRuntimeConfigInput | null | undefined,
  options: { transport?: HttpTransport; signal?: AbortSignal; validateUrl?: (url: string) => Promise<void> | void } = {}
): Promise<ProviderModelsFetchResult> {
  if (!config) {
    return { ok: false, provider: 'custom', models: [], source: 'preset', error: '未提供有效的 AI 服务配置' };
  }
  const runtimeConfig = normalizeAiRuntimeConfig(config);
  const preset = PROVIDER_PRESETS[runtimeConfig.provider];
  const fallbackModels = [...preset.recommendedModels];

  if (runtimeConfig.protocol === 'local-rule') {
    return { ok: true, provider: 'local-rule', models: ['classical-rule-engine'], source: 'preset' };
  }
  if (!runtimeConfig.baseUrl) {
    return { ok: fallbackModels.length > 0, provider: runtimeConfig.provider, models: fallbackModels, source: 'preset', error: '缺少 Base URL，已返回预设推荐列表' };
  }

  const transport = options.transport ?? createFetchTransport();
  const cleanBase = runtimeConfig.baseUrl.replace(/\/+$/, '');
  const dedupeModels = (list: unknown[]): string[] => [...new Set(list.map((m) => String(m || '').trim()).filter(Boolean))];

  try {
    await assertEndpointSafe(cleanBase, options.validateUrl);
    if (runtimeConfig.protocol === 'gemini') {
      const keyQuery = runtimeConfig.apiKey ? `?key=${encodeURIComponent(runtimeConfig.apiKey)}` : '';
      const res = await transport.request({ url: `${cleanBase}/models${keyQuery}`, method: 'GET', signal: options.signal, timeoutMs: 12000 });
      if (!res.ok) {
        return { ok: false, provider: runtimeConfig.provider, models: fallbackModels, source: 'preset', error: `Gemini 模型拉取失败 (HTTP ${res.status}): ${sanitizeSecretText(await res.text()).slice(0, 180)}` };
      }
      const data = await res.json<{ models?: Array<{ name?: string; supportedGenerationMethods?: string[] }> }>();
      const models = dedupeModels(
        (data.models ?? [])
          .filter((m) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
          .map((m) => String(m.name || '').replace(/^models\//, ''))
      );
      return models.length > 0
        ? { ok: true, provider: runtimeConfig.provider, models, source: 'remote' }
        : { ok: true, provider: runtimeConfig.provider, models: fallbackModels, source: 'preset' };
    }

    if (runtimeConfig.protocol === 'anthropic') {
      if (!runtimeConfig.apiKey) {
        return { ok: true, provider: runtimeConfig.provider, models: fallbackModels, source: 'preset' };
      }
      const v1Base = /\/v1$/.test(cleanBase) ? cleanBase : `${cleanBase}/v1`;
      const res = await transport.request({
        url: `${v1Base}/models`,
        method: 'GET',
        headers: { 'x-api-key': runtimeConfig.apiKey, 'anthropic-version': '2023-06-01' },
        signal: options.signal,
        timeoutMs: 12000
      });
      if (!res.ok) {
        return { ok: true, provider: runtimeConfig.provider, models: fallbackModels, source: 'preset', error: `Anthropic 远端拉取失败 (HTTP ${res.status})，已回退预设推荐列表` };
      }
      const data = await res.json<{ data?: Array<{ id?: string; name?: string }> }>();
      const models = dedupeModels((data.data ?? []).map((m) => m.id || m.name));
      return models.length > 0
        ? { ok: true, provider: runtimeConfig.provider, models, source: 'remote' }
        : { ok: true, provider: runtimeConfig.provider, models: fallbackModels, source: 'preset' };
    }

    // OpenAI-compatible and Ollama
    const apiBase = cleanBase.replace(/\/chat\/completions$/, '');
    const headers: Record<string, string> = {};
    if (runtimeConfig.apiKey) headers.Authorization = `Bearer ${runtimeConfig.apiKey}`;
    let lastError = '';

    try {
      const res = await transport.request({ url: `${apiBase}/models`, method: 'GET', headers, signal: options.signal, timeoutMs: 12000 });
      if (res.ok) {
        const data = await res.json<{ data?: Array<string | { id?: string; name?: string }>; models?: Array<string | { id?: string; name?: string }> }>();
        const rawItems = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
        const models = dedupeModels(rawItems.map((item) => (typeof item === 'string' ? item : (item?.id || item?.name))));
        if (models.length > 0) return { ok: true, provider: runtimeConfig.provider, models, source: 'remote' };
        lastError = '服务返回空模型列表';
      } else {
        lastError = `HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    if (runtimeConfig.provider === 'ollama') {
      const ollamaRoot = apiBase.replace(/\/v1$/, '');
      const tagRes = await transport.request({ url: `${ollamaRoot}/api/tags`, method: 'GET', signal: options.signal, timeoutMs: 10000 });
      if (tagRes.ok) {
        const tagData = await tagRes.json<{ models?: Array<{ name?: string; model?: string }> }>();
        const models = dedupeModels((tagData.models ?? []).map((m) => m.name || m.model));
        if (models.length > 0) return { ok: true, provider: runtimeConfig.provider, models, source: 'remote' };
      }
    }

    return { ok: false, provider: runtimeConfig.provider, models: fallbackModels, source: 'preset', error: `拉取模型列表失败（${sanitizeSecretText(lastError)}）` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, provider: runtimeConfig.provider, models: fallbackModels, source: 'preset', error: `拉取模型列表失败（${sanitizeSecretText(msg)}）` };
  }
}

/**
 * Send a lightweight connectivity probe to validate credentials, endpoint reachability, and latency.
 *
 * @param config Provider configuration to probe.
 * @param options Optional transport, AbortSignal, and URL validator.
 * @returns Sanitized connectivity probe result matching `AiConnectionTestResult`.
 */
export async function testAiConnection(
  config: AiRuntimeConfigInput | null | undefined,
  options: { transport?: HttpTransport; signal?: AbortSignal; validateUrl?: (url: string) => Promise<void> | void } = {}
): Promise<AiConnectionTestResult & { reply: string }> {
  const start = Date.now();
  if (!config) {
    return { ok: false, provider: 'none', model: '', latencyMs: 0, reply: '', error: '未找到待测 AI 配置' };
  }
  const runtimeConfig = normalizeAiRuntimeConfig(config);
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
      timeoutMs: 20000,
      transport: options.transport,
      signal: options.signal,
      validateUrl: options.validateUrl
    });
    return {
      ok: true,
      provider: runtimeConfig.provider,
      model: res.model || runtimeConfig.model,
      latencyMs: Date.now() - start,
      reply: res.text.trim()
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      provider: runtimeConfig.provider,
      model: runtimeConfig.model,
      latencyMs: Date.now() - start,
      reply: '',
      error: sanitizeSecretText(msg).slice(0, 500)
    };
  }
}
