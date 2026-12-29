import { describe, expect, it, vi } from 'vitest';
import { divine, DEFAULT_STRATEGY_CONFIG, MEIHUA_FORBIDDEN_TERMS, type StrategyConfig } from '@yijing/core';
import { AiSseEventSchema, type VerificationAnalytics } from '@yijing/contracts';
import {
  buildCompactChartFacts,
  buildDirectReadingMessages,
  buildDualEngineProposal,
  buildLocalRuleInterpretation,
  buildProtocolRequest,
  callAiCompletion,
  computeContextBudget,
  computeStatisticalProposal,
  createFetchTransport,
  DEFAULT_HTTP_RESPONSE_MAX_BYTES,
  fetchProviderModels,
  maskApiKey,
  normalizeAiRuntimeConfig,
  parseSseStream,
  PROVIDER_PRESETS,
  sanitizeSecretText,
  streamAiCompletion,
  testAiConnection,
  validateAndClampStrategyPatch,
  type HttpRequestOptions,
  type HttpResponse,
  type HttpStreamResponse,
  type HttpTransport,
  type VerifiedCaseSummary
} from '../src/index.js';

// 单一事实源：10 词门禁列表直接取自 @yijing/core，并由下方合同用例锁死原始 10 词强度。
const LIUYAO_FORBIDDEN_TERMS = [...MEIHUA_FORBIDDEN_TERMS];

function createMockTransport(handlers: {
  request?: (opts: HttpRequestOptions) => Promise<Partial<HttpResponse> & { status: number; bodyText?: string }>;
  stream?: (opts: HttpRequestOptions) => Promise<Partial<HttpStreamResponse> & { status: number; chunks?: string[]; bodyText?: string }>;
}): { transport: HttpTransport; calls: Array<{ kind: 'request' | 'stream'; opts: HttpRequestOptions; parsedBody: Record<string, unknown> | null }> } {
  const calls: Array<{ kind: 'request' | 'stream'; opts: HttpRequestOptions; parsedBody: Record<string, unknown> | null }> = [];
  const transport: HttpTransport = {
    async request(opts) {
      calls.push({ kind: 'request', opts, parsedBody: opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : null });
      const res = handlers.request ? await handlers.request(opts) : { status: 200, bodyText: '{}' };
      const bodyText = res.bodyText ?? '{}';
      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        headers: res.headers ?? { 'content-type': 'application/json' },
        text: async () => bodyText,
        json: async <T = unknown>() => JSON.parse(bodyText) as T
      };
    },
    async stream(opts) {
      calls.push({ kind: 'stream', opts, parsedBody: opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : null });
      const res = handlers.stream ? await handlers.stream(opts) : { status: 200, chunks: [] };
      const bodyText = res.bodyText ?? '';
      const chunks = res.chunks ?? [];
      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        headers: res.headers ?? { 'content-type': 'text/event-stream' },
        text: async () => bodyText,
        async *stream() {
          for (const c of chunks) {
            if (opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
            yield c;
          }
        }
      };
    }
  };
  return { transport, calls };
}

/**
 * Create a lazily-pulled upstream body stream that records bytes produced and whether it was cancelled.
 *
 * @param chunk Text chunk pattern enqueued repeatedly.
 * @returns Response body plus production/cancellation probes.
 */
function createLazyUpstreamStream(chunk: string): {
  body: ReadableStream<Uint8Array>;
  getProducedBytes: () => number;
  isCancelled: () => boolean;
} {
  const encoded = new TextEncoder().encode(chunk);
  let producedBytes = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      producedBytes += encoded.byteLength;
      controller.enqueue(encoded);
    },
    cancel() {
      cancelled = true;
    }
  });
  return { body, getProducedBytes: () => producedBytes, isCancelled: () => cancelled };
}

describe('@yijing/ai presets, protocol adapters & HttpTransport', () => {
  it('defines modern presets without sending deprecated temperature by default', () => {
    expect(Object.keys(PROVIDER_PRESETS)).toEqual(
      expect.arrayContaining(['deepseek', 'openai', 'gemini', 'anthropic', 'qwen', 'zhipu', 'kimi', 'ollama', 'custom', 'local-rule'])
    );

    const dsCfg = normalizeAiRuntimeConfig({ provider: 'deepseek', apiKey: 'sk-test1234567890', reasoningEffort: 'medium' });
    const dsReq = buildProtocolRequest(dsCfg, { systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi' }] }, false);
    expect(dsReq.body.temperature).toBeUndefined();
    expect(dsReq.body.max_tokens).toBeUndefined();
    expect(dsReq.body.thinking).toEqual({ type: 'enabled' });
    expect(dsReq.body.reasoning_effort).toBe('high');

    const dsOffReq = buildProtocolRequest(dsCfg, { messages: [{ role: 'user', content: 'hi' }], reasoningEffort: 'off' }, false);
    expect(dsOffReq.body.thinking).toEqual({ type: 'disabled' });
    expect(dsOffReq.body.reasoning_effort).toBeUndefined();

    const oaiCfg = normalizeAiRuntimeConfig({ provider: 'openai', apiKey: 'sk-test1234567890', reasoningEffort: 'max' });
    const oaiReq = buildProtocolRequest(oaiCfg, { messages: [{ role: 'user', content: 'hi' }] }, true);
    expect(oaiReq.body.temperature).toBeUndefined();
    expect(oaiReq.body.reasoning_effort).toBe('high');
    expect(oaiReq.body.stream_options).toEqual({ include_usage: true });

    const gemCfg = normalizeAiRuntimeConfig({ provider: 'gemini', apiKey: 'AIzaTestKey12345678', reasoningEffort: 'off' });
    const gemReq = buildProtocolRequest(gemCfg, { systemPrompt: 's', messages: [{ role: 'user', content: 'hi' }] }, false);
    expect((gemReq.body.generationConfig as Record<string, unknown>).temperature).toBeUndefined();
    expect((gemReq.body.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingBudget: 128 });

    const claudeCfg = normalizeAiRuntimeConfig({ provider: 'anthropic', apiKey: 'sk-ant-1234567890' });
    const claudeReq = buildProtocolRequest(claudeCfg, { systemPrompt: 's', messages: [{ role: 'user', content: 'hi' }] }, true);
    expect(claudeReq.body.temperature).toBeUndefined();
    expect(claudeReq.body.stream_options).toBeUndefined();
    expect(claudeReq.body.max_tokens).toBe(16384);
  });

  it('scales history and case budgets dynamically across 32K~1M context windows', () => {
    const b32k = computeContextBudget(32768);
    const b128k = computeContextBudget(131072);
    const b1m = computeContextBudget(1048576);
    expect(b32k.maxHistoryRounds).toBeLessThan(b128k.maxHistoryRounds);
    expect(b128k.maxHistoryRounds).toBeLessThan(b1m.maxHistoryRounds);
    expect(b32k.maxRelatedCases).toBeLessThan(b1m.maxRelatedCases);
  });

  it('automatically retries without reasoning_effort / stream_options on HTTP 400', async () => {
    let attempt = 0;
    const { transport, calls } = createMockTransport({
      request: async () => {
        attempt += 1;
        if (attempt === 1) {
          return { status: 400, bodyText: '{"error":"unsupported parameter: reasoning_effort"}' };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({
            model: 'gpt-5',
            choices: [{ message: { content: '断语清晰' } }],
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
          })
        };
      }
    });

    const res = await callAiCompletion(
      { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test1234567890', reasoningEffort: 'high' },
      { messages: [{ role: 'user', content: '测' }], transport }
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.parsedBody?.reasoning_effort).toBe('high');
    expect(calls[1]?.parsedBody?.reasoning_effort).toBeUndefined();
    expect(res.text).toBe('断语清晰');
    expect(res.usage?.totalTokens).toBe(150);
  });

  it('parses SSE delta and reasoning events conforming to AiSseEventSchema across providers', async () => {
    const sseChunks = [
      'data: {"model":"deepseek-v4-pro","choices":[{"delta":{"reasoning_content":"先查用神"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"### 一、卦象总览"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"\\n主线明确"}}],"usage":{"prompt_tokens":42,"completion_tokens":18,"total_tokens":60}}\n\n',
      'data: [DONE]\n\n'
    ];
    const { transport } = createMockTransport({
      stream: async () => ({ status: 200, chunks: sseChunks })
    });

    const events: Array<{ type: string; text: string }> = [];
    const result = await streamAiCompletion(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test1234567890' },
      {
        messages: [{ role: 'user', content: '解卦' }],
        transport,
        onEvent: (ev) => {
          expect(AiSseEventSchema.safeParse(ev).success).toBe(true);
          events.push(ev);
        }
      }
    );

    expect(events).toEqual([
      { type: 'reasoning', text: '先查用神' },
      { type: 'delta', text: '### 一、卦象总览' },
      { type: 'delta', text: '\n主线明确' }
    ]);
    expect(result.text).toBe('### 一、卦象总览\n主线明确');
    expect(result.reasoning).toBe('先查用神');
    expect(result.model).toBe('deepseek-v4-pro');
    expect(result.usage?.totalTokens).toBe(60);
  });

  it('accepts mixed-case content-type headers on streaming responses', async () => {
    const { transport, calls } = createMockTransport({
      stream: async () => ({
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        bodyText: JSON.stringify({
          model: 'deepseek-v4-pro',
          choices: [{ message: { content: '非流式回退命中' } }],
          usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }
        })
      })
    });
    const res = await streamAiCompletion(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test1234567890' },
      { messages: [{ role: 'user', content: 'hi' }], transport }
    );
    expect(calls).toHaveLength(1);
    expect(res.text).toBe('非流式回退命中');
    expect(res.usage?.totalTokens).toBe(7);
  });

  it('rejects upstream SSE error frames and sanitizes leaked secrets', async () => {
    async function* errorStream() {
      yield 'data: {"error":{"message":"invalid Bearer secretToken12345678 sk-secret99999999"}}\n\n';
    }
    const gen = parseSseStream('openai', errorStream(), 'gpt-5');
    await expect(gen.next()).rejects.toThrow(/Bearer \*\*\*.*sk-\*\*\*/);
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-****abcd');
    expect(sanitizeSecretText('https://x.test?key=AIzaSecretValue12345678')).not.toContain('AIzaSecretValue');
  });

  it('falls back when AbortSignal.timeout/any are missing and cleans up transport signals', async () => {
    const originalTimeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
    const originalAny = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
    Object.defineProperty(AbortSignal, 'timeout', {
      value: undefined,
      configurable: true,
      writable: true
    });
    Object.defineProperty(AbortSignal, 'any', {
      value: undefined,
      configurable: true,
      writable: true
    });
    vi.useFakeTimers();
    try {
      const okTransport = createFetchTransport(
        async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
      );
      const controller = new AbortController();
      const res = await okTransport.request({
        url: 'https://api.example.com/v1/models',
        method: 'GET',
        signal: controller.signal,
        timeoutMs: 1000
      });
      expect(await res.json()).toEqual({ ok: true });
      expect(vi.getTimerCount()).toBe(0);

      const encoder = new TextEncoder();
      const streamTransport = createFetchTransport(
        async () =>
          new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
                c.close();
              }
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } }
          )
      );
      const streamController = new AbortController();
      const streamRes = await streamTransport.stream({
        url: 'https://api.example.com/v1/chat/completions',
        method: 'POST',
        body: '{}',
        signal: streamController.signal,
        timeoutMs: 1000
      });
      const chunks: string[] = [];
      for await (const chunk of streamRes.stream()) chunks.push(chunk);
      expect(chunks.join('')).toContain('"content":"hi"');
      expect(vi.getTimerCount()).toBe(0);

      const failingTransport = createFetchTransport(async () => {
        throw new Error('network down');
      });
      await expect(
        failingTransport.request({ url: 'https://api.example.com/fail', timeoutMs: 1000 })
      ).rejects.toThrow('network down');
      expect(vi.getTimerCount()).toBe(0);

      const pendingFetch = ((
        _input: RequestInfo | URL,
        init?: RequestInit
      ) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        })) as unknown as typeof globalThis.fetch;
      const timeoutTransport = createFetchTransport(pendingFetch);
      const timeoutPromise = timeoutTransport.request({
        url: 'https://api.example.com/slow',
        timeoutMs: 50
      });
      const timeoutAssertion = expect(timeoutPromise).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(50);
      await timeoutAssertion;
      expect(vi.getTimerCount()).toBe(0);

      const abortController = new AbortController();
      const abortPromise = timeoutTransport.request({
        url: 'https://api.example.com/slow',
        signal: abortController.signal,
        timeoutMs: 5000
      });
      const abortAssertion = expect(abortPromise).rejects.toMatchObject({ name: 'AbortError' });
      abortController.abort();
      await abortAssertion;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      if (originalTimeout) Object.defineProperty(AbortSignal, 'timeout', originalTimeout);
      else delete (AbortSignal as unknown as Record<string, unknown>).timeout;
      if (originalAny) Object.defineProperty(AbortSignal, 'any', originalAny);
      else delete (AbortSignal as unknown as Record<string, unknown>).any;
      vi.useRealTimers();
    }
  });

  it('supports model discovery and connection probing via injected transport', async () => {
    const { transport } = createMockTransport({
      request: async (opts) => {
        if (opts.url.endsWith('/models')) {
          return { status: 200, bodyText: JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] }) };
        }
        return { status: 200, bodyText: JSON.stringify({ model: 'deepseek-flash', choices: [{ message: { content: '连接正常' } }] }) };
      }
    });

    const modelsRes = await fetchProviderModels(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test1234567890' },
      { transport }
    );
    expect(modelsRes.ok).toBe(true);
    expect(modelsRes.source).toBe('remote');
    expect(modelsRes.models).toEqual(['deepseek-flash', 'deepseek-v4-pro']);

    const probeRes = await testAiConnection(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test1234567890' },
      { transport }
    );
    expect(probeRes.ok).toBe(true);
    expect(probeRes.reply).toBe('连接正常');
  });

  it('parses Anthropic and Gemini SSE reasoning/text frames and retries stream on HTTP 400', async () => {
    async function* anthropicChunks() {
      yield 'data: {"type":"message_start","message":{"model":"claude-sonnet-4-5","usage":{"input_tokens":20}}}\n\n';
      yield 'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"先看世爻"}}\n\n';
      yield 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"卦象稳健"}}\n\n';
      yield 'data: {"type":"message_delta","usage":{"output_tokens":12}}\n\n';
    }
    const aEvents: Array<{ type: string; text: string }> = [];
    const aGen = parseSseStream('anthropic', anthropicChunks(), 'claude-sonnet-4-5');
    let aStep = await aGen.next();
    while (!aStep.done) {
      aEvents.push(aStep.value);
      aStep = await aGen.next();
    }
    expect(aEvents).toEqual([
      { type: 'reasoning', text: '先看世爻' },
      { type: 'delta', text: '卦象稳健' }
    ]);
    expect(aStep.value.usage?.promptTokens).toBe(20);
    expect(aStep.value.usage?.completionTokens).toBe(12);

    async function* geminiChunks() {
      yield 'data: {"modelVersion":"gemini-2.5-pro","candidates":[{"content":{"parts":[{"thought":true,"text":"查体用"},{"text":"体旺用衰"}]}}],"usageMetadata":{"promptTokenCount":15,"candidatesTokenCount":8,"totalTokenCount":23}}\n\n';
    }
    const gEvents: Array<{ type: string; text: string }> = [];
    const gGen = parseSseStream('gemini', geminiChunks(), 'gemini-2.5-pro');
    let gStep = await gGen.next();
    while (!gStep.done) {
      gEvents.push(gStep.value);
      gStep = await gGen.next();
    }
    expect(gEvents).toEqual([
      { type: 'reasoning', text: '查体用' },
      { type: 'delta', text: '体旺用衰' }
    ]);
    expect(gStep.value.usage?.totalTokens).toBe(23);

    let streamAttempt = 0;
    const { transport, calls } = createMockTransport({
      stream: async () => {
        streamAttempt += 1;
        if (streamAttempt === 1) {
          return { status: 400, bodyText: '{"error":"unknown field stream_options"}' };
        }
        return {
          status: 200,
          chunks: ['data: {"choices":[{"delta":{"content":"降级重试成功"}}]}\n\n', 'data: [DONE]\n\n']
        };
      }
    });
    const retryRes = await streamAiCompletion(
      { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test1234567890', reasoningEffort: 'low' },
      { messages: [{ role: 'user', content: '流式测试' }], transport }
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.parsedBody?.stream_options).toEqual({ include_usage: true });
    expect(calls[1]?.parsedBody?.stream_options).toBeUndefined();
    expect(retryRes.text).toBe('降级重试成功');
  });
});

describe('@yijing/ai SSE framing, [DONE] termination & transport cleanup', () => {
  it('parses multi-line data frames and CR-only line endings per SSE event semantics', async () => {
    async function* multiLine() {
      yield 'data: {"choices":[\n';
      yield 'data: {"delta":{"content":"多行拼接"}}]}\n\n';
    }
    const multiGen = parseSseStream('openai', multiLine(), 'gpt-5');
    const multiEvents: Array<{ type: string; text: string }> = [];
    let multiStep = await multiGen.next();
    while (!multiStep.done) {
      multiEvents.push(multiStep.value);
      multiStep = await multiGen.next();
    }
    expect(multiEvents).toEqual([{ type: 'delta', text: '多行拼接' }]);
    expect(multiStep.value.text).toBe('多行拼接');

    async function* crOnly() {
      yield 'data: {"choices":[{"delta":{"content":"CR帧"}}]}\r\r';
    }
    const crGen = parseSseStream('openai', crOnly(), 'gpt-5');
    const crFirst = await crGen.next();
    expect(crFirst).toMatchObject({ done: false, value: { type: 'delta', text: 'CR帧' } });
    const crFinal = await crGen.next();
    expect(crFinal.done).toBe(true);
    expect(crFinal.value.text).toBe('CR帧');
  });

  it('accepts single-newline separated complete JSON data lines and [DONE], but still rejects truncated tail', async () => {
    async function* singleNewlineFrames() {
      yield 'data: {"choices":[{"delta":{"content":"第一段"}}]}\n';
      yield 'data: {"choices":[{"delta":{"content":"第二段"}}]}';
    }
    const compatGen = parseSseStream('openai', singleNewlineFrames(), 'gpt-5');
    const compatEvents: Array<{ type: string; text: string }> = [];
    let compatStep = await compatGen.next();
    while (!compatStep.done) {
      compatEvents.push(compatStep.value);
      compatStep = await compatGen.next();
    }
    expect(compatEvents).toEqual([
      { type: 'delta', text: '第一段' },
      { type: 'delta', text: '第二段' }
    ]);
    expect(compatStep.value.text).toBe('第一段第二段');

    async function* singleNewlineDone() {
      yield 'data: {"choices":[{"delta":{"content":"兼容"}}]}\ndata: [DONE]\n';
    }
    const doneGen = parseSseStream('openai', singleNewlineDone(), 'gpt-5');
    const doneFirst = await doneGen.next();
    expect(doneFirst).toMatchObject({ done: false, value: { type: 'delta', text: '兼容' } });
    const doneFinal = await doneGen.next();
    expect(doneFinal.done).toBe(true);
    expect(doneFinal.value.text).toBe('兼容');

    async function* truncatedTail() {
      yield 'data: {"choices":[{"delta":{"content":"完整行"}}]}\n';
      yield 'data: {"choices":[{"delta":';
    }
    const truncatedGen = parseSseStream('openai', truncatedTail(), 'gpt-5');
    const truncatedFirst = await truncatedGen.next();
    expect(truncatedFirst).toMatchObject({ done: false, value: { type: 'delta', text: '完整行' } });
    await expect(truncatedGen.next()).rejects.toThrow(/帧不完整/);
  });

  it('throws sanitized errors for malformed frames and truncated tails', async () => {
    async function* badFrame() {
      yield 'data: not-json Bearer secretToken12345678\n\n';
    }
    const badGen = parseSseStream('openai', badFrame(), 'gpt-5');
    await expect(badGen.next()).rejects.toThrow(/AI 流式响应帧解析失败: not-json Bearer \*\*\*/);

    async function* truncated() {
      yield 'data: {"choices":[{"delta":{"content":"半句"}}]}\n\n';
      yield 'data: {"choices":[{"delta":';
    }
    const truncGen = parseSseStream('openai', truncated(), 'gpt-5');
    const first = await truncGen.next();
    expect(first).toMatchObject({ done: false, value: { type: 'delta', text: '半句' } });
    await expect(truncGen.next()).rejects.toThrow(/帧不完整/);
  });

  it('stops on data: [DONE] without waiting for keep-alive heartbeats or EOF', async () => {
    const transport: HttpTransport = {
      async request() {
        throw new Error('unexpected request');
      },
      async stream(opts) {
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'text/event-stream' },
          text: async () => '',
          async *stream() {
            yield 'data: {"choices":[{"delta":{"content":"完整答案"}}]}\n\n';
            yield 'data: [DONE]\n\n';
            while (!opts.signal?.aborted) {
              await new Promise<void>((resolve) => setTimeout(resolve, 10));
              if (opts.signal?.aborted) break;
              yield ': keep-alive\n\n';
            }
            throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
          }
        };
      }
    };
    const res = await streamAiCompletion(
      { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test1234567890' },
      { messages: [{ role: 'user', content: '保活测试' }], transport, timeoutMs: 300 }
    );
    expect(res.text).toBe('完整答案');
  });

  it('cancels the reader and releases its lock when the body stream ends early', async () => {
    let cancelled = false;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"部分"}}]}\n\n'));
      },
      cancel() {
        cancelled = true;
      }
    });
    const transport = createFetchTransport(async () =>
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );
    const res = await transport.stream({
      url: 'https://api.example.com/v1/chat/completions',
      method: 'POST',
      body: '{}'
    });
    const iterator = res.stream()[Symbol.asyncIterator]() as AsyncGenerator<string>;
    const first = await iterator.next();
    expect(first.done).toBe(false);
    await iterator.return?.(undefined);
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
  });
});

describe('@yijing/ai HTTP 200 wrapped errors, empty replies & Gemini key hygiene', () => {
  const openaiCfg = { provider: 'openai' as const, baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test1234567890' };

  it('rejects HTTP 200 wrapped error, empty text and HTML in non-streaming completion', async () => {
    const errorTransport = createMockTransport({
      request: async () => ({
        status: 200,
        bodyText: JSON.stringify({ error: { message: 'upstream overloaded Bearer secretToken12345678' } })
      })
    }).transport;
    await expect(
      callAiCompletion(openaiCfg, { messages: [{ role: 'user', content: 'hi' }], transport: errorTransport })
    ).rejects.toThrow(/upstream overloaded Bearer \*\*\*/);

    const emptyTransport = createMockTransport({
      request: async () => ({
        status: 200,
        bodyText: JSON.stringify({ choices: [{ message: { content: '   ' } }] })
      })
    }).transport;
    await expect(
      callAiCompletion(openaiCfg, { messages: [{ role: 'user', content: 'hi' }], transport: emptyTransport })
    ).rejects.toThrow(/未返回有效解卦内容/);

    const htmlTransport = createMockTransport({
      request: async () => ({ status: 200, bodyText: '<html>Bad Gateway</html>' })
    }).transport;
    await expect(
      callAiCompletion(openaiCfg, { messages: [{ role: 'user', content: 'hi' }], transport: htmlTransport })
    ).rejects.toThrow(/AI 服务返回非 JSON 响应/);
  });

  it('rejects JSON fallback error/empty/HTML and never invokes callbacks before validation', async () => {
    const jsonTransport = (bodyText: string) =>
      createMockTransport({
        stream: async () => ({
          status: 200,
          headers: { 'Content-Type': 'application/json' },
          bodyText
        })
      }).transport;
    const deltas: string[] = [];
    const reasonings: string[] = [];
    const callbacks = {
      onDelta: (t: string) => deltas.push(t),
      onReasoning: (t: string) => reasonings.push(t)
    };

    await expect(
      streamAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport: jsonTransport(JSON.stringify({ error: { message: 'wrapped error' } })),
        ...callbacks
      })
    ).rejects.toThrow(/wrapped error/);

    await expect(
      streamAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport: jsonTransport(JSON.stringify({ choices: [{ message: { content: '' } }] })),
        ...callbacks
      })
    ).rejects.toThrow(/未返回有效解卦内容/);

    await expect(
      streamAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport: jsonTransport('<html>oops</html>'),
        ...callbacks
      })
    ).rejects.toThrow(/AI 服务返回非 JSON 响应/);

    expect(deltas).toEqual([]);
    expect(reasonings).toEqual([]);
  });

  it('treats empty or error-wrapped connection probe replies as failures', async () => {
    const emptyProbeTransport = createMockTransport({
      request: async () => ({ status: 200, bodyText: JSON.stringify({ choices: [{ message: { content: '  ' } }] }) })
    }).transport;
    const emptyProbe = await testAiConnection(openaiCfg, { transport: emptyProbeTransport });
    expect(emptyProbe.ok).toBe(false);
    expect(emptyProbe.reply).toBe('');
    expect(emptyProbe.error).toMatch(/未返回有效/);

    const secret = 'sk-probe-leak-12345678';
    const errorProbeTransport = createMockTransport({
      request: async () => ({ status: 200, bodyText: JSON.stringify({ error: { message: `invalid api key ${secret}` } }) })
    }).transport;
    const errorProbe = await testAiConnection({ ...openaiCfg, apiKey: secret }, { transport: errorProbeTransport });
    expect(errorProbe.ok).toBe(false);
    expect(errorProbe.error).not.toContain(secret);
  });

  it('sends Gemini credentials via x-goog-api-key header and never in URLs', async () => {
    const geminiKey = 'AIzaSecretValue123456';
    const gemCfg = normalizeAiRuntimeConfig({ provider: 'gemini', apiKey: geminiKey });
    const nonStreamReq = buildProtocolRequest(gemCfg, { messages: [{ role: 'user', content: 'hi' }] }, false);
    const streamReq = buildProtocolRequest(gemCfg, { messages: [{ role: 'user', content: 'hi' }] }, true);
    expect(nonStreamReq.url).not.toContain('key=');
    expect(streamReq.url).not.toContain('key=');
    expect(nonStreamReq.headers['x-goog-api-key']).toBe(geminiKey);
    expect(streamReq.headers['x-goog-api-key']).toBe(geminiKey);

    const { transport, calls } = createMockTransport({
      request: async () => ({
        status: 200,
        bodyText: JSON.stringify({
          models: [{ name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] }]
        })
      })
    });
    const modelsRes = await fetchProviderModels({ provider: 'gemini', apiKey: geminiKey }, { transport });
    expect(modelsRes.ok).toBe(true);
    expect(modelsRes.models).toEqual(['gemini-2.5-pro']);
    expect(calls[0]?.opts.url).not.toContain('key=');
    expect(calls[0]?.opts.headers?.['x-goog-api-key']).toBe(geminiKey);
  });

  it('sanitizes transport exceptions while preserving AbortError semantics', async () => {
    const geminiKey = 'AIzaSecretValue123456';
    const throwingTransport: HttpTransport = {
      async request(opts) {
        throw new Error(`HTTP 代理请求失败: error sending request for url (${opts.url}) key=${geminiKey} key=plainleakkey123456 token=plainToken987654`);
      },
      async stream(opts) {
        throw new Error(`流式连接失败: error sending request for url (${opts.url}) Bearer secretToken12345678`);
      }
    };
    const reqErr = await callAiCompletion(
      { provider: 'gemini', apiKey: geminiKey },
      { messages: [{ role: 'user', content: 'hi' }], transport: throwingTransport }
    ).then(() => null, (err: unknown) => err as Error);
    expect(reqErr).toBeInstanceOf(Error);
    expect(reqErr?.message).not.toContain(geminiKey);
    expect(reqErr?.message).not.toContain('plainleakkey123456');
    expect(reqErr?.message).not.toContain('plainToken987654');
    expect(reqErr?.message).not.toContain('AIzaSecretValue');
    expect(sanitizeSecretText('x-goog-api-key: plainHeaderKey98765')).not.toContain('plainHeaderKey98765');
    expect(sanitizeSecretText('用神旺相，世应相生')).toBe('用神旺相，世应相生');

    const streamErr = await streamAiCompletion(
      { provider: 'gemini', apiKey: geminiKey },
      { messages: [{ role: 'user', content: 'hi' }], transport: throwingTransport }
    ).then(() => null, (err: unknown) => err as Error);
    expect(streamErr).toBeInstanceOf(Error);
    expect(streamErr?.message).not.toContain(geminiKey);
    expect(streamErr?.message).not.toContain('secretToken12345678');

    const controller = new AbortController();
    controller.abort();
    const abortingTransport: HttpTransport = {
      async request() {
        throw new DOMException('操作已取消', 'AbortError');
      },
      async stream() {
        throw new DOMException('操作已取消', 'AbortError');
      }
    };
    await expect(
      callAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport: abortingTransport,
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    await expect(
      streamAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport: abortingTransport
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('@yijing/ai zero-hallucination prompt builder & strict school isolation', () => {
  it('locks the single-source 10 forbidden terms gate to the canonical Liuyao list', () => {
    expect([...MEIHUA_FORBIDDEN_TERMS]).toEqual([
      '纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'
    ]);
  });

  it('enforces strict Meihua school isolation without leaking Liuyao fields', () => {
    const chart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 8],
      question: '此次合作能否顺利落地？',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const facts = buildCompactChartFacts(chart, DEFAULT_STRATEGY_CONFIG);
    const cal = facts.calendar as Record<string, unknown>;
    expect(cal.xunkong).toBeUndefined();
    expect(cal.yuepo).toBeUndefined();
    expect(facts.liuyao).toBeUndefined();
    expect(facts.meihua).toBeDefined();

    const prompt = buildDirectReadingMessages(chart, { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG });
    expect(prompt.systemPrompt).toContain('流派纯粹');
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(prompt.systemPrompt).not.toContain(term);
      for (const msg of prompt.messages) {
        expect(msg.content).not.toContain(term);
      }
    }
    expect(prompt.messages[0]?.content).toContain(chart.chartId);

    const offlineReading = buildLocalRuleInterpretation(chart, { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG });
    expect(offlineReading).toContain(chart.chartId);
    expect(offlineReading).toContain('体用');
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(offlineReading).not.toContain(term);
    }
  });

  it('keeps meihua static-chart / follow-up prompts and zhouyi prompt free of forbidden terms', () => {
    const staticChart = divine({
      mode: 'meihua',
      method: 'manual',
      lines: [7, 7, 7, 7, 7, 7],
      question: '静卦测试',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    expect(staticChart.hexagrams.bian).toBeNull();
    const prompt = buildDirectReadingMessages(
      staticChart,
      { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG },
      {
        history: [
          { role: 'assistant', content: '首轮梅花解卦' },
          { role: 'user', content: '后续如何？' }
        ],
        followUpQuestion: '再细说应期'
      }
    );
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(prompt.systemPrompt).not.toContain(term);
      for (const msg of prompt.messages) {
        expect(msg.content).not.toContain(term);
      }
    }
    const offlineReading = buildLocalRuleInterpretation(staticChart, { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG });
    expect(offlineReading).toContain('（静卦）');
    expect(offlineReading).not.toContain('六爻静卦');
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(offlineReading).not.toContain(term);
    }

    const zhouyiChart = divine({
      mode: 'zhouyi',
      method: 'coins',
      seed: 'zhouyi-isolation-seed',
      question: '古筮隔离测试',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const zhouyiPrompt = buildDirectReadingMessages(zhouyiChart, { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG });
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(zhouyiPrompt.systemPrompt).not.toContain(term);
      for (const msg of zhouyiPrompt.messages) {
        expect(msg.content).not.toContain(term);
      }
    }
  });

  it('filters relatedCases by same school before slicing and excludes cross-school diagnosisSummary', () => {
    const chart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 8],
      question: '此次合作能否顺利落地？',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const crossSchoolCases = Array.from({ length: 4 }, (_, idx) => ({
      chartId: `LY-CROSS-${idx + 1}`,
      mode: 'liuyao',
      categoryId: chart.category.id,
      categoryName: '通用',
      benName: '乾为天',
      outcome: 'accurate',
      diagnosisSummary: '主用神取「应爻(妻财)」，六亲旺衰需参月破'
    }));
    const sameSchoolCase = {
      chartId: 'MH-SAME-1',
      mode: 'meihua',
      categoryId: chart.category.id,
      categoryName: '通用',
      benName: '乾为天',
      outcome: 'accurate' as const,
      diagnosisSummary: '梅花体用生克，变卦结局吉'
    };
    const prompt = buildDirectReadingMessages(
      chart,
      { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG },
      { relatedCases: [...crossSchoolCases, sameSchoolCase], contextWindow: 32768 }
    );
    const userContent = prompt.messages[0]?.content || '';
    expect(userContent).toContain('MH-SAME-1');
    expect(userContent).not.toContain('LY-CROSS-1');
    expect(userContent).not.toContain('主用神');
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(prompt.systemPrompt).not.toContain(term);
      expect(userContent).not.toContain(term);
    }
  });

  it('locks follow-up questions onto the original chartId and merges consecutive turns', () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'prompt-test-seed',
      question: '今年跳槽是否顺利？',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const prompt = buildDirectReadingMessages(
      chart,
      { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG },
      {
        history: [
          { role: 'assistant', content: '首轮解卦结论' },
          { role: 'user', content: '第一个追问' }
        ],
        followUpQuestion: '如果推迟到秋季呢？',
        contextWindow: 32768
      }
    );
    expect(prompt.messages).toHaveLength(3);
    expect(prompt.messages[2]?.role).toBe('user');
    expect(prompt.messages[2]?.content).toContain(chart.chartId);
    expect(prompt.messages[2]?.content).toContain('如果推迟到秋季呢？');
  });
});

describe('@yijing/ai strategy clamping & dual-engine optimizer', () => {
  const sampleAnalytics: VerificationAnalytics = {
    totalReadings: 4,
    verifiedCount: 4,
    pendingCount: 0,
    accuracyRate: 0.5,
    strictAccuracyRate: 0.25,
    averageScore: 3,
    outcomeDistribution: { accurate: 1, partial: 2, inaccurate: 1, pending: 0 },
    timingDistribution: { early: 0, exact: 1, late: 3, missed: 0, na: 0 },
    byMode: [
      { mode: 'liuyao', total: 4, verified: 4, accurate: 1, partial: 2, inaccurate: 1, accuracyRate: 0.5, averageScore: 3 }
    ],
    byCategory: [],
    byStrategyVersion: [],
    feedbackTagCounts: [
      { tag: '忽视空破', count: 3 },
      { tag: '应期偏晚', count: 3 }
    ],
    suggestOptimize: true
  };

  const sampleCases: VerifiedCaseSummary[] = [
    { chartId: 'YJ-1', mode: 'liuyao', categoryId: 'career', categoryName: '事业', question: 'Q1', benName: '乾为天', outcome: 'partial', accuracyScore: 3, timingMatch: 'late', feedbackTags: ['忽视空破', '应期偏晚'] },
    { chartId: 'YJ-2', mode: 'liuyao', categoryId: 'career', categoryName: '事业', question: 'Q2', benName: '坤为地', outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', feedbackTags: ['忽视空破', '应期偏晚'] },
    { chartId: 'YJ-3', mode: 'liuyao', categoryId: 'career', categoryName: '事业', question: 'Q3', benName: '水雷屯', outcome: 'partial', accuracyScore: 3, timingMatch: 'late', feedbackTags: ['忽视空破'] }
  ];

  it('clamps out-of-range parameters and blocks immutable-law violations', () => {
    const res = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, {
      liuyaoWeights: { xunkongPenalty: 99, yuepoPenalty: -5 },
      aiReadingStyle: {
        customGuidelines: [
          { id: 'bad', scope: 'meihua', rule: '梅花解卦时加入六亲和世应分析', evidenceChartIds: [] },
          { id: 'good', scope: 'liuyao', rule: '严查主用神旬空与月破', evidenceChartIds: ['YJ-1'] }
        ]
      }
    });
    expect(res.config.liuyaoWeights.xunkongPenalty).toBe(2.0);
    expect(res.config.liuyaoWeights.yuepoPenalty).toBe(0.5);
    expect(res.config.aiReadingStyle.customGuidelines).toHaveLength(1);
    expect(res.warnings.length).toBeGreaterThanOrEqual(3);
  });

  it('computes statistical proposals and safely clamps AI optimizer output', async () => {
    const stat = computeStatisticalProposal({ version: 1, config: DEFAULT_STRATEGY_CONFIG }, sampleAnalytics, sampleCases);
    expect(stat.proposedConfig.liuyaoWeights.yingqiBias).toBe('conservative');
    expect(stat.proposedConfig.liuyaoWeights.xunkongPenalty).toBeGreaterThan(1.0);
    expect(stat.diff.length).toBeGreaterThan(0);

    const { transport } = createMockTransport({
      request: async () => ({
        status: 200,
        bodyText: JSON.stringify({
          model: 'deepseek-v4-pro',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  diagnosisMarkdown: '## AI 诊断\n需要提高旬空权重',
                  proposedPatch: { liuyaoWeights: { xunkongPenalty: 8.5, yingqiBias: 'conservative' } },
                  changeSummary: '提高旬空警示并采用保守应期',
                  rationale: '多例应期偏晚与忽视空破',
                  targetedIssues: ['忽视空破'],
                  evidenceChartIds: ['YJ-1', 'YJ-2']
                })
              }
            }
          ]
        })
      })
    });

    const dual = await buildDualEngineProposal(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test1234567890' },
      { version: 1, config: DEFAULT_STRATEGY_CONFIG },
      sampleAnalytics,
      sampleCases,
      { transport }
    );
    expect(dual.analyzerMode).toBe('ai');
    expect(dual.finalProposal.proposedConfig.liuyaoWeights.xunkongPenalty).toBe(2.0);
    expect(dual.finalProposal.warnings.length).toBeGreaterThan(0);
  });

  it('keeps meihua optimizer guidelines free of forbidden terms while retaining liuyao terms', () => {
    const meihuaCases: VerifiedCaseSummary[] = [
      { chartId: 'MH-1', mode: 'meihua', categoryId: 'career', categoryName: '事业', question: 'Q1', benName: '乾为天', outcome: 'partial', accuracyScore: 3, timingMatch: 'late', feedbackTags: ['应期偏晚', '过于乐观'] },
      { chartId: 'MH-2', mode: 'meihua', categoryId: 'career', categoryName: '事业', question: 'Q2', benName: '坤为地', outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', feedbackTags: ['应期偏晚', '过于乐观'] },
      { chartId: 'MH-3', mode: 'meihua', categoryId: 'career', categoryName: '事业', question: 'Q3', benName: '水雷屯', outcome: 'partial', accuracyScore: 3, timingMatch: 'exact', feedbackTags: ['断语含糊'] }
    ];
    const meihuaAnalytics: VerificationAnalytics = {
      ...sampleAnalytics,
      byMode: [
        { mode: 'meihua', total: 3, verified: 3, accurate: 0, partial: 2, inaccurate: 1, accuracyRate: 0.33, averageScore: 2.67 }
      ],
      feedbackTagCounts: [
        { tag: '应期偏晚', count: 2 },
        { tag: '过于乐观', count: 2 },
        { tag: '断语含糊', count: 1 }
      ]
    };
    const meihuaStat = computeStatisticalProposal({ version: 1, config: DEFAULT_STRATEGY_CONFIG }, meihuaAnalytics, meihuaCases);
    const meihuaChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 8],
      question: '梅花策略优化隔离',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const meihuaPrompt = buildDirectReadingMessages(meihuaChart, {
      version: 2,
      name: '优化后策略',
      config: meihuaStat.proposedConfig
    });
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(meihuaPrompt.systemPrompt).not.toContain(term);
      for (const msg of meihuaPrompt.messages) {
        expect(msg.content).not.toContain(term);
      }
    }

    const liuyaoStat = computeStatisticalProposal({ version: 1, config: DEFAULT_STRATEGY_CONFIG }, sampleAnalytics, sampleCases);
    const liuyaoChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'liuyao-optimizer-retain-terms',
      question: '六爻策略优化',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const liuyaoPrompt = buildDirectReadingMessages(liuyaoChart, {
      version: 2,
      name: '优化后策略',
      config: liuyaoStat.proposedConfig
    });
    expect(liuyaoPrompt.systemPrompt).toContain('历史多例验卦应期偏晚');
    expect(liuyaoPrompt.systemPrompt).toContain('用神出空填实');
  });

  it('sanitizes and length-limits aiFallbackReason when optimizer AI call fails', async () => {
    const secret = 'sk-optsecret1234567890';
    const { transport } = createMockTransport({
      request: async () => {
        throw new Error(`${secret} 优化请求失败 ${'x'.repeat(500)}`);
      }
    });
    const dual = await buildDualEngineProposal(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: secret },
      { version: 1, config: DEFAULT_STRATEGY_CONFIG },
      sampleAnalytics,
      sampleCases,
      { transport }
    );
    expect(dual.analyzerMode).toBe('statistical');
    expect(dual.aiFallbackReason).toBeTruthy();
    expect(dual.aiFallbackReason).not.toContain(secret);
    expect((dual.aiFallbackReason || '').length).toBeLessThanOrEqual(400);
  });
});

describe('@yijing/ai upstream byte limits (SS-03)', () => {
  const openaiCfg = { provider: 'openai' as const, baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test1234567890' };

  it('enforces response byte caps with real streaming counting and cancels the upstream reader', async () => {
    const upstream = createLazyUpstreamStream('x'.repeat(16 * 1024));
    const transport = createFetchTransport(async () =>
      new Response(upstream.body, { status: 200, headers: { 'content-type': 'application/json' } })
    );
    const res = await transport.request({
      url: 'https://api.example.com/v1/chat/completions',
      method: 'POST',
      body: '{}',
      maxBytes: 64 * 1024
    });
    const err = await res.text().then(() => null, (e: unknown) => e as Error);
    expect(err?.message).toMatch(/超过大小上限/);
    expect(err?.message).not.toContain('xxxxxxxxxxxxxxxx');
    expect(upstream.isCancelled()).toBe(true);
    expect(upstream.getProducedBytes()).toBeLessThan(512 * 1024);

    let defaultCancelled = false;
    const declaredTooLarge = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(1));
        },
        cancel() {
          defaultCancelled = true;
        }
      }),
      { status: 200, headers: { 'content-length': String(DEFAULT_HTTP_RESPONSE_MAX_BYTES + 1) } }
    );
    const defaultTransport = createFetchTransport(async () => declaredTooLarge);
    const defaultRes = await defaultTransport.request({ url: 'https://api.example.com/v1/models' });
    await expect(defaultRes.text()).rejects.toThrow(/超过大小上限/);
    expect(defaultCancelled).toBe(true);
  });

  it('caps large error bodies and oversized JSON completions through adapter callers', async () => {
    const upstream = createLazyUpstreamStream('e'.repeat(16 * 1024));
    const errorTransport = createFetchTransport(async () =>
      new Response(upstream.body, { status: 502, headers: { 'content-type': 'application/json' } })
    );
    const err = await streamAiCompletion(openaiCfg, {
      messages: [{ role: 'user', content: 'hi' }],
      transport: errorTransport,
      maxResponseBytes: 64 * 1024
    }).then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err?.message).toMatch(/超过大小上限/);
    expect(err?.message).not.toContain('eeeeeeeeeeeeeeee');
    expect(upstream.isCancelled()).toBe(true);
    expect(upstream.getProducedBytes()).toBeLessThan(512 * 1024);

    const reqErrorUpstream = createLazyUpstreamStream('e'.repeat(16 * 1024));
    const reqErrorTransport = createFetchTransport(async () =>
      new Response(reqErrorUpstream.body, { status: 400, headers: { 'content-type': 'application/json' } })
    );
    await expect(
      callAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport: reqErrorTransport,
        maxResponseBytes: 64 * 1024
      })
    ).rejects.toThrow(/超过大小上限/);
    expect(reqErrorUpstream.isCancelled()).toBe(true);
    expect(reqErrorUpstream.getProducedBytes()).toBeLessThan(512 * 1024);

    const bigOk = createLazyUpstreamStream('{"choices":' + 'a'.repeat(8 * 1024));
    const okTransport = createFetchTransport(async () =>
      new Response(bigOk.body, { status: 200, headers: { 'content-type': 'application/json' } })
    );
    await expect(
      callAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport: okTransport,
        maxResponseBytes: 64 * 1024
      })
    ).rejects.toThrow(/超过大小上限/);
    expect(bigOk.isCancelled()).toBe(true);
    expect(bigOk.getProducedBytes()).toBeLessThan(512 * 1024);
  });

  it('aborts SSE streams when a single line or cumulative stream exceeds configured caps', async () => {
    let closed = false;
    async function* endlessLine() {
      try {
        while (true) yield 'x'.repeat(64);
      } finally {
        closed = true;
      }
    }
    const lineGen = parseSseStream('openai', endlessLine(), 'gpt-5', {
      maxLineBytes: 128,
      maxTotalBytes: 1024 * 1024
    });
    await expect(lineGen.next()).rejects.toThrow(/单行超过大小上限/);
    expect(closed).toBe(true);

    async function* endlessFrames() {
      while (true) yield 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n';
    }
    const totalGen = parseSseStream('openai', endlessFrames(), 'gpt-5', {
      maxLineBytes: 1024,
      maxTotalBytes: 180
    });
    let totalError: unknown = null;
    try {
      for (let i = 0; i < 50; i++) {
        const step = await totalGen.next();
        if (step.done) break;
      }
    } catch (err) {
      totalError = err;
    }
    expect(String(totalError)).toMatch(/总大小上限/);

    const { transport } = createMockTransport({
      stream: async () => ({ status: 200, chunks: [`data: ${'x'.repeat(256)}`] })
    });
    await expect(
      streamAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport,
        maxSseLineBytes: 64
      })
    ).rejects.toThrow(/单行超过大小上限/);

    let cancelled = false;
    const encoder = new TextEncoder();
    const overlongBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(`data: {"choices":[{"delta":{"content":"${'x'.repeat(200)}"}}]}\n\n`)
        );
      },
      cancel() {
        cancelled = true;
      }
    });
    const overlongTransport = createFetchTransport(async () =>
      new Response(overlongBody, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );
    await expect(
      streamAiCompletion(openaiCfg, {
        messages: [{ role: 'user', content: 'hi' }],
        transport: overlongTransport,
        maxSseLineBytes: 64
      })
    ).rejects.toThrow(/单行超过大小上限/);
    expect(cancelled).toBe(true);
    expect(overlongBody.locked).toBe(false);
  });
});

describe('@yijing/ai cross-school strategy guardrails (P1-28)', () => {
  const contaminatedConfig: StrategyConfig = {
    ...DEFAULT_STRATEGY_CONFIG,
    aiReadingStyle: {
      ...DEFAULT_STRATEGY_CONFIG.aiReadingStyle,
      structureEmphasis: ['旬空真假与月破折损核验', '首段明确定性结论与边界条件'],
      customGuidelines: [
        { id: 'dirty-all', scope: 'all', rule: '下断前须核对主用神旺衰与忌神生克', evidenceChartIds: ['X1'] },
        { id: 'clean-all', scope: 'all', rule: '首段给出明确结论与边界条件', evidenceChartIds: [] },
        { id: 'dirty-meihua', scope: 'meihua', rule: '梅花断卦须重点参考世应关系与伏神隐显', evidenceChartIds: [] },
        { id: 'liuyao-legal', scope: 'liuyao', rule: '严查主用神旬空与月破', evidenceChartIds: ['Y1'] }
      ]
    }
  };

  it('filters legacy Liuyao-contaminated guidelines/emphasis from non-Liuyao prompts while keeping Liuyao terms', () => {
    const meihuaChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 8],
      question: '污染策略梅花提示词隔离',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const meihuaPrompt = buildDirectReadingMessages(meihuaChart, {
      version: 2,
      name: '存量污染策略',
      config: contaminatedConfig
    });
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(meihuaPrompt.systemPrompt).not.toContain(term);
      for (const msg of meihuaPrompt.messages) expect(msg.content).not.toContain(term);
    }
    expect(meihuaPrompt.systemPrompt).toContain('首段给出明确结论与边界条件');
    expect(meihuaPrompt.systemPrompt).toContain('首段明确定性结论与边界条件');
    expect(meihuaPrompt.appliedGuidelines.map((g) => g.id)).toEqual(['clean-all']);
    expect(meihuaPrompt.systemPrompt).not.toContain('主用神');
    expect(meihuaPrompt.systemPrompt).not.toContain('伏神');

    const localReading = buildLocalRuleInterpretation(
      meihuaChart,
      { version: 2, name: '存量污染策略', config: contaminatedConfig },
      { appliedGuidelines: contaminatedConfig.aiReadingStyle.customGuidelines }
    );
    for (const term of LIUYAO_FORBIDDEN_TERMS) expect(localReading).not.toContain(term);
    expect(localReading).toContain('首段给出明确结论与边界条件');
    expect(localReading).not.toContain('主用神');

    const zhouyiChart = divine({
      mode: 'zhouyi',
      method: 'coins',
      seed: 'zhouyi-contamination-filter',
      question: '污染策略古筮提示词隔离',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const zhouyiPrompt = buildDirectReadingMessages(zhouyiChart, {
      version: 2,
      name: '存量污染策略',
      config: contaminatedConfig
    });
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(zhouyiPrompt.systemPrompt).not.toContain(term);
      for (const msg of zhouyiPrompt.messages) expect(msg.content).not.toContain(term);
    }
    expect(zhouyiPrompt.appliedGuidelines.map((g) => g.id)).toEqual(['clean-all']);

    const liuyaoChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'liuyao-contamination-retain',
      question: '合法六爻准则保留',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const liuyaoPrompt = buildDirectReadingMessages(liuyaoChart, {
      version: 2,
      name: '存量污染策略',
      config: contaminatedConfig
    });
    expect(liuyaoPrompt.systemPrompt).toContain('严查主用神旬空与月破');
    expect(liuyaoPrompt.systemPrompt).toContain('用神');
  });

  it('keeps pure Meihua/Zhouyi optimization samples from producing Liuyao guidelines or weights', () => {
    const meihuaCases: VerifiedCaseSummary[] = [
      { chartId: 'MH-1', mode: 'meihua', categoryId: 'career', categoryName: '事业', question: 'Q1', benName: '乾为天', outcome: 'partial', accuracyScore: 3, timingMatch: 'late', feedbackTags: ['应期偏晚', '过于乐观', '忽视旺衰'] },
      { chartId: 'MH-2', mode: 'meihua', categoryId: 'career', categoryName: '事业', question: 'Q2', benName: '坤为地', outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', feedbackTags: ['应期偏晚', '过于乐观', '忽视体党用党'] },
      { chartId: 'MH-3', mode: 'meihua', categoryId: 'career', categoryName: '事业', question: 'Q3', benName: '水雷屯', outcome: 'partial', accuracyScore: 3, timingMatch: 'late', feedbackTags: ['应期偏晚', '断语含糊'] },
      { chartId: 'MH-4', mode: 'meihua', categoryId: 'career', categoryName: '事业', question: 'Q4', benName: '山水蒙', outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'early', feedbackTags: ['应期偏早', '过于悲观', '流派不合'] }
    ];
    const meihuaAnalytics: VerificationAnalytics = {
      totalReadings: 4,
      verifiedCount: 4,
      pendingCount: 0,
      accuracyRate: 0.25,
      strictAccuracyRate: 0,
      averageScore: 2.5,
      outcomeDistribution: { accurate: 0, partial: 2, inaccurate: 2, pending: 0 },
      timingDistribution: { early: 1, exact: 0, late: 3, missed: 0, na: 0 },
      byMode: [
        { mode: 'meihua', total: 4, verified: 4, accurate: 0, partial: 2, inaccurate: 2, accuracyRate: 0.25, averageScore: 2.5 }
      ],
      byCategory: [],
      byStrategyVersion: [],
      feedbackTagCounts: [
        { tag: '应期偏晚', count: 3 },
        { tag: '过于乐观', count: 2 }
      ],
      suggestOptimize: true
    };
    const proposal = computeStatisticalProposal(
      { version: 1, config: DEFAULT_STRATEGY_CONFIG },
      meihuaAnalytics,
      meihuaCases
    );
    expect(proposal.proposedPatch.liuyaoWeights).toBeUndefined();
    expect(proposal.proposedConfig.liuyaoWeights.yingqiBias).toBe(DEFAULT_STRATEGY_CONFIG.liuyaoWeights.yingqiBias);
    expect(proposal.proposedPatch.zhouyiStrategy).toBeUndefined();
    const guidelines = proposal.proposedConfig.aiReadingStyle.customGuidelines;
    expect(guidelines.some((g) => g.scope === 'liuyao')).toBe(false);
    expect(guidelines.some((g) => g.id.startsWith('stat-yingqi') || g.id === 'stat-kongpo' || g.id === 'stat-jintui' || g.id === 'stat-feifu' || g.id === 'stat-yongshen')).toBe(false);
    for (const g of guidelines) {
      for (const term of LIUYAO_FORBIDDEN_TERMS) expect(g.rule).not.toContain(term);
    }
    const emphasisText = proposal.proposedConfig.aiReadingStyle.structureEmphasis.join('|');
    for (const term of LIUYAO_FORBIDDEN_TERMS) expect(emphasisText).not.toContain(term);
    expect(emphasisText).not.toContain('化进神');
    expect(emphasisText).not.toContain('出空实破');

    const meihuaChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 8],
      question: '纯梅花统计优化提示词',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const meihuaPrompt = buildDirectReadingMessages(meihuaChart, {
      version: 2,
      name: '纯梅花优化策略',
      config: proposal.proposedConfig
    });
    for (const term of LIUYAO_FORBIDDEN_TERMS) {
      expect(meihuaPrompt.systemPrompt).not.toContain(term);
      for (const msg of meihuaPrompt.messages) expect(msg.content).not.toContain(term);
    }

    const zhouyiCases: VerifiedCaseSummary[] = [
      { chartId: 'ZY-1', mode: 'zhouyi', categoryId: 'career', categoryName: '事业', question: 'Z1', benName: '乾为天', outcome: 'partial', accuracyScore: 3, timingMatch: 'late', feedbackTags: ['忽视当位承乘'] },
      { chartId: 'ZY-2', mode: 'zhouyi', categoryId: 'career', categoryName: '事业', question: 'Z2', benName: '坤为地', outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', feedbackTags: ['忽视当位承乘'] }
    ];
    const zhouyiProposal = computeStatisticalProposal(
      { version: 1, config: DEFAULT_STRATEGY_CONFIG },
      meihuaAnalytics,
      zhouyiCases
    );
    expect(zhouyiProposal.proposedPatch.liuyaoWeights).toBeUndefined();
    expect(zhouyiProposal.proposedConfig.aiReadingStyle.customGuidelines.some((g) => g.scope === 'liuyao')).toBe(false);
    expect(zhouyiProposal.proposedConfig.aiReadingStyle.customGuidelines.some((g) => g.id === 'stat-zhouyi-position')).toBe(true);
    expect(zhouyiProposal.proposedConfig.aiReadingStyle.structureEmphasis).toEqual([]);
  });
});

describe('@yijing/ai Anthropic/Gemini protocol parity (P1-33)', () => {
  const anthropicCfg = normalizeAiRuntimeConfig({
    provider: 'anthropic',
    apiKey: 'sk-ant-test',
    model: 'claude-sonnet-4-5'
  });
  const geminiCfg = normalizeAiRuntimeConfig({
    provider: 'gemini',
    apiKey: 'test-key',
    model: 'gemini-2.5-pro'
  });

  it('maps Anthropic reasoningEffort to thinking budgets with max_tokens > budget_tokens', () => {
    const high = buildProtocolRequest(
      anthropicCfg,
      { messages: [{ role: 'user', content: 'hi' }], reasoningEffort: 'high' },
      true
    );
    expect(high.body.thinking).toEqual({ type: 'enabled', budget_tokens: 16384 });
    expect(Number(high.body.max_tokens)).toBeGreaterThan(16384);
    expect(high.sentReasoningControl).toBe(true);

    const off = buildProtocolRequest(
      anthropicCfg,
      { messages: [{ role: 'user', content: 'hi' }], reasoningEffort: 'off' },
      true
    );
    expect(off.body.thinking).toBeUndefined();
    expect(off.body.max_tokens).toBe(16384);
    expect(off.sentReasoningControl).toBe(false);
    expect(JSON.stringify(off.body)).not.toBe(JSON.stringify(high.body));

    for (const [effort, budget] of [
      ['low', 1024],
      ['medium', 4096],
      ['high', 16384],
      ['max', 32768]
    ] as const) {
      const req = buildProtocolRequest(
        anthropicCfg,
        { messages: [{ role: 'user', content: 'hi' }], reasoningEffort: effort },
        false
      );
      expect(req.body.thinking).toEqual({ type: 'enabled', budget_tokens: budget });
      expect(Number(req.body.max_tokens)).toBeGreaterThan(budget);
      expect(req.sentReasoningControl).toBe(true);
    }

    const probe = buildProtocolRequest(
      anthropicCfg,
      { messages: [{ role: 'user', content: 'hi' }], reasoningEffort: 'high', _internalProbeLimit: 64 },
      false
    );
    expect(probe.body.max_tokens).toBe(64);
    expect(probe.body.thinking).toBeUndefined();
    expect(probe.sentReasoningControl).toBe(false);
  });

  it('merges system prompts/messages and normalizes adjacent roles for Anthropic and Gemini', () => {
    const messages = [
      { role: 'system' as const, content: '系统一' },
      { role: 'user' as const, content: 'U1' },
      { role: 'user' as const, content: 'U2' },
      { role: 'assistant' as const, content: 'A1' },
      { role: 'assistant' as const, content: 'A2' },
      { role: 'system' as const, content: '系统二' }
    ];
    const ant = buildProtocolRequest(anthropicCfg, { systemPrompt: '顶层系统', messages }, true);
    expect(ant.body.system).toBe('顶层系统\n\n系统一\n\n系统二');
    expect(ant.body.messages).toEqual([
      { role: 'user', content: 'U1\n\nU2' },
      { role: 'assistant', content: 'A1\n\nA2' }
    ]);

    const antLead = buildProtocolRequest(
      anthropicCfg,
      { messages: [{ role: 'assistant', content: '已有回答' }, { role: 'user', content: '追问' }] },
      false
    );
    expect((antLead.body.messages as Array<{ role: string }>)[0]?.role).toBe('user');

    const gem = buildProtocolRequest(geminiCfg, { systemPrompt: '顶层系统', messages }, true);
    expect((gem.body.systemInstruction as { parts: Array<{ text: string }> }).parts[0]?.text).toBe('顶层系统\n\n系统一\n\n系统二');
    expect(gem.body.contents).toEqual([
      { role: 'user', parts: [{ text: 'U1\n\nU2' }] },
      { role: 'model', parts: [{ text: 'A1\n\nA2' }] }
    ]);

    const gemLead = buildProtocolRequest(
      geminiCfg,
      { messages: [{ role: 'assistant', content: '已有回答' }, { role: 'user', content: '追问' }] },
      false
    );
    expect((gemLead.body.contents as Array<{ role: string }>)[0]?.role).toBe('user');
  });

  it('retries without Anthropic thinking on HTTP 400 for both non-streaming and streaming', async () => {
    const reqCalls: Array<Record<string, unknown> | null> = [];
    const reqTransport: HttpTransport = {
      async request(opts) {
        reqCalls.push(opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : null);
        if (reqCalls.length === 1) {
          return {
            status: 400,
            ok: false,
            headers: { 'content-type': 'application/json' },
            text: async () => '{"error":{"message":"thinking is not supported"}}',
            json: async <T = unknown>() => ({}) as T
          };
        }
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'application/json' },
          text: async () => JSON.stringify({ content: [{ type: 'text', text: '降级成功' }], model: 'claude-sonnet-4-5' }),
          json: async <T = unknown>() => ({}) as T
        };
      },
      async stream() {
        throw new Error('unused stream');
      }
    };
    const res = await callAiCompletion(
      { provider: 'anthropic', apiKey: 'sk-ant-test', model: 'claude-sonnet-4-5', reasoningEffort: 'high' },
      { messages: [{ role: 'user', content: 'hi' }], transport: reqTransport }
    );
    expect(res.text).toBe('降级成功');
    expect(reqCalls).toHaveLength(2);
    expect(reqCalls[0]?.thinking).toEqual({ type: 'enabled', budget_tokens: 16384 });
    expect(reqCalls[1]?.thinking).toBeUndefined();
    expect(reqCalls[1]?.max_tokens).toBe(16384);

    const streamCalls: Array<Record<string, unknown> | null> = [];
    const streamTransport: HttpTransport = {
      async request() {
        throw new Error('unused request');
      },
      async stream(opts) {
        streamCalls.push(opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : null);
        if (streamCalls.length === 1) {
          return {
            status: 400,
            ok: false,
            headers: { 'content-type': 'application/json' },
            text: async () => '{"error":"thinking not supported"}',
            stream: async function* () {}
          };
        }
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'text/event-stream' },
          text: async () => '',
          async *stream() {
            yield 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"流式降级"}}\n\n';
          }
        };
      }
    };
    const streamRes = await streamAiCompletion(
      { provider: 'anthropic', apiKey: 'sk-ant-test', model: 'claude-sonnet-4-5', reasoningEffort: 'high' },
      { messages: [{ role: 'user', content: 'hi' }], transport: streamTransport }
    );
    expect(streamRes.text).toBe('流式降级');
    expect(streamCalls).toHaveLength(2);
    expect(streamCalls[0]?.thinking).toEqual({ type: 'enabled', budget_tokens: 16384 });
    expect(streamCalls[1]?.thinking).toBeUndefined();
    expect(streamCalls[1]?.max_tokens).toBe(16384);
  });

  it('merges system-role reading history into the system prompt instead of dropping it', () => {
    const chart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 8],
      question: '历史系统轮保留',
      datetime: '2026-04-06T10:30:00+08:00'
    });
    const prompt = buildDirectReadingMessages(
      chart,
      { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG },
      {
        history: [
          { role: 'system', content: '历史系统上下文：保持审慎' },
          { role: 'user', content: '历史提问' },
          { role: 'assistant', content: '历史回答' }
        ]
      }
    );
    expect(prompt.systemPrompt).toContain('历史系统上下文：保持审慎');
    expect(prompt.messages.every((m) => m.role === 'user' || m.role === 'assistant')).toBe(true);
    expect(prompt.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(prompt.messages[0]?.content).toContain('历史提问');
    expect(prompt.messages[1]?.content).toContain('历史回答');
  });
});
