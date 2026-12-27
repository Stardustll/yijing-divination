import { describe, expect, it, vi } from 'vitest';
import { divine, DEFAULT_STRATEGY_CONFIG } from '@yijing/core';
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

describe('@yijing/ai zero-hallucination prompt builder & strict school isolation', () => {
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
    expect(prompt.systemPrompt).toContain('严禁在梅花解卦中出现六亲、六神、世应、纳甲地支、旬空、月破');
    expect(prompt.messages[0]?.content).toContain(chart.chartId);

    const offlineReading = buildLocalRuleInterpretation(chart, { version: 1, name: 'v1', config: DEFAULT_STRATEGY_CONFIG });
    expect(offlineReading).toContain(chart.chartId);
    expect(offlineReading).toContain('体用');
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
});
