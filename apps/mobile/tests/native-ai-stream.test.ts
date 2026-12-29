// @vitest-environment node
import type { HttpOptions, HttpResponse as CapHttpResponse } from '@capacitor/core';
import { describe, expect, it, vi } from 'vitest';
import { streamAiCompletion } from '@yijing/ai';
import {
  createMobileFetch,
  createMobileHttpTransport,
  type CapacitorHttpLike
} from '../src/native/nativeHttp';

const OPENAI_SSE =
  'data: {"model":"deepseek-v4-pro","choices":[{"delta":{"reasoning_content":"先察世应"}}]}\n\n' +
  'data: {"choices":[{"delta":{"content":"乾卦刚健"}}]}\n\n' +
  'data: {"choices":[{"delta":{"content":"，中正笃行。"}}],"usage":{"prompt_tokens":21,"completion_tokens":9,"total_tokens":30}}\n\n' +
  'data: [DONE]\n\n';

function capResponse(input: {
  status: number;
  headers?: Record<string, string>;
  data?: unknown;
  url?: string;
}): CapHttpResponse {
  return {
    status: input.status,
    headers: input.headers ?? {},
    data: input.data ?? '',
    url: input.url ?? 'https://api.example.com'
  };
}

function createUnexpectedFetchSpy(): ReturnType<typeof vi.fn> {
  return vi.fn(async () => {
    throw new Error('nativestream 不应调用 fetch');
  });
}

describe('mobile native AI streaming via CapacitorHttp', () => {
  it('streams native AI SSE through CapacitorHttp without fetch and parses reasoning/usage/model', async () => {
    const fetchSpy = createUnexpectedFetchSpy();
    const capReqSpy = vi.fn(
      async (_options: HttpOptions): Promise<CapHttpResponse> =>
        capResponse({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Request-Id': 'req-native-1' },
          data: OPENAI_SSE
        })
    );
    const capacitorHttp: CapacitorHttpLike = { request: capReqSpy };
    const transport = createMobileHttpTransport({
      native: true,
      capacitorHttp,
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });

    const direct = await transport.stream({
      url: 'https://api.deepseek.com/v1/chat/completions',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-flash', stream: true })
    });
    expect(direct.status).toBe(200);
    expect(direct.ok).toBe(true);
    expect(direct.headers['content-type']).toContain('text/event-stream');
    expect(direct.headers['x-request-id']).toBe('req-native-1');
    expect(await direct.text()).toBe(OPENAI_SSE);

    const events: Array<{ type: string; text: string }> = [];
    const result = await streamAiCompletion(
      {
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-test-native-key',
        model: 'deepseek-flash'
      },
      {
        systemPrompt: '你是解卦助手',
        messages: [{ role: 'user', content: '测试原生流式' }],
        timeoutMs: 5000,
        transport,
        onReasoning: (text) => events.push({ type: 'reasoning', text }),
        onDelta: (text) => events.push({ type: 'delta', text })
      }
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(capReqSpy).toHaveBeenCalledTimes(2);
    const reqOptions = capReqSpy.mock.calls[1]?.[0];
    expect(reqOptions).toMatchObject({
      url: 'https://api.deepseek.com/v1/chat/completions',
      method: 'POST',
      responseType: 'text',
      disableRedirects: true
    });
    expect(reqOptions?.headers?.Authorization).toBe('Bearer sk-test-native-key');
    expect(JSON.parse(String(reqOptions?.data))).toMatchObject({
      model: 'deepseek-flash',
      stream: true
    });

    expect(events).toEqual([
      { type: 'reasoning', text: '先察世应' },
      { type: 'delta', text: '乾卦刚健' },
      { type: 'delta', text: '，中正笃行。' }
    ]);
    expect(result.text).toBe('乾卦刚健，中正笃行。');
    expect(result.reasoning).toBe('先察世应');
    expect(result.model).toBe('deepseek-v4-pro');
    expect(result.provider).toBe('deepseek');
    expect(result.usage).toMatchObject({ promptTokens: 21, completionTokens: 9, totalTokens: 30 });
  });

  it('retries native SSE on HTTP 400 without falling back to fetch', async () => {
    const fetchSpy = createUnexpectedFetchSpy();
    const requestBodies: Array<Record<string, unknown>> = [];
    let attempt = 0;
    const capacitorHttp: CapacitorHttpLike = {
      async request(options) {
        attempt += 1;
        requestBodies.push(JSON.parse(String(options.data)) as Record<string, unknown>);
        if (attempt === 1) {
          return capResponse({
            status: 400,
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify({ error: 'unsupported parameter: stream_options' }),
            url: options.url
          });
        }
        return capResponse({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
          data:
            'data: {"model":"gpt-5","choices":[{"delta":{"content":"降级重试成功"}}]}\n\n' +
            'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":6,"total_tokens":11}}\n\n' +
            'data: [DONE]\n\n',
          url: options.url
        });
      }
    };
    const transport = createMobileHttpTransport({
      native: true,
      capacitorHttp,
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });

    const result = await streamAiCompletion(
      { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-openai', model: 'gpt-5' },
      { messages: [{ role: 'user', content: 'hi' }], transport, timeoutMs: 5000 }
    );

    expect(attempt).toBe(2);
    expect(requestBodies[0]?.stream_options).toEqual({ include_usage: true });
    expect(requestBodies[1]?.stream_options).toBeUndefined();
    expect(result.text).toBe('降级重试成功');
    expect(result.model).toBe('gpt-5');
    expect(result.usage?.totalTokens).toBe(11);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns non-2xx native responses and surfaces HTTP 500 errors', async () => {
    const fetchSpy = createUnexpectedFetchSpy();
    const capacitorHttp: CapacitorHttpLike = {
      async request(options) {
        return capResponse({
          status: 500,
          headers: { 'Content-Type': 'application/json' },
          data: JSON.stringify({ error: 'upstream exploded' }),
          url: options.url
        });
      }
    };
    const transport = createMobileHttpTransport({
      native: true,
      capacitorHttp,
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });

    const res = await transport.stream({
      url: 'https://api.deepseek.com/v1/chat/completions',
      method: 'POST',
      body: JSON.stringify({ stream: true })
    });
    expect(res.status).toBe(500);
    expect(res.ok).toBe(false);
    expect(await res.text()).toBe('{"error":"upstream exploded"}');

    await expect(
      streamAiCompletion(
        { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test-key', model: 'deepseek-flash' },
        { messages: [{ role: 'user', content: 'hi' }], transport, timeoutMs: 5000 }
      )
    ).rejects.toThrow(/HTTP 500.*upstream exploded/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('enforces AbortSignal before request, during request, and while reading the native stream', async () => {
    const fetchSpy = createUnexpectedFetchSpy();
    const capSpy = vi.fn(
      async (_options: HttpOptions): Promise<CapHttpResponse> =>
        capResponse({ status: 200, headers: { 'content-type': 'text/event-stream' }, data: OPENAI_SSE })
    );
    const transport = createMobileHttpTransport({
      native: true,
      capacitorHttp: { request: capSpy },
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      transport.stream({
        url: 'https://api.deepseek.com/v1/chat/completions',
        method: 'POST',
        body: JSON.stringify({ stream: true }),
        signal: preAborted.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(capSpy).not.toHaveBeenCalled();

    let release: (value: CapHttpResponse) => void = () => undefined;
    const pendingCapHttp: CapacitorHttpLike = {
      request: () =>
        new Promise<CapHttpResponse>((resolve) => {
          release = resolve;
        })
    };
    const pendingTransport = createMobileHttpTransport({
      native: true,
      capacitorHttp: pendingCapHttp,
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });
    const midFlight = new AbortController();
    const pending = pendingTransport.stream({
      url: 'https://api.deepseek.com/v1/chat/completions',
      method: 'POST',
      body: JSON.stringify({ stream: true }),
      signal: midFlight.signal
    });
    midFlight.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    release(capResponse({ status: 200, headers: {}, data: OPENAI_SSE }));

    const controller = new AbortController();
    const resolved = await transport.stream({
      url: 'https://api.deepseek.com/v1/chat/completions',
      method: 'POST',
      body: JSON.stringify({ stream: true }),
      signal: controller.signal
    });
    controller.abort();
    await expect(resolved.text()).rejects.toMatchObject({ name: 'AbortError' });
    const consume = async () => {
      for await (const _chunk of resolved.stream()) {
        // stream should reject before yielding once aborted
      }
    };
    await expect(consume()).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('times out a pending native stream request when timeoutMs elapses', async () => {
    const fetchSpy = createUnexpectedFetchSpy();
    const pendingCapHttp: CapacitorHttpLike = {
      request: () => new Promise<CapHttpResponse>(() => undefined)
    };
    const transport = createMobileHttpTransport({
      native: true,
      capacitorHttp: pendingCapHttp,
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });
    await expect(
      transport.stream({
        url: 'https://api.deepseek.com/v1/chat/completions',
        method: 'POST',
        body: JSON.stringify({ stream: true }),
        timeoutMs: 20
      })
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back when AbortSignal.timeout/any are missing and cleans up timers', async () => {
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
      const fetchSpy = createUnexpectedFetchSpy();
      const transport = createMobileHttpTransport({
        native: true,
        capacitorHttp: {
          async request(options) {
            return capResponse({
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
              data: OPENAI_SSE,
              url: options.url
            });
          }
        },
        fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
      });

      const okController = new AbortController();
      const okRes = await transport.stream({
        url: 'https://api.deepseek.com/v1/chat/completions',
        method: 'POST',
        body: JSON.stringify({ stream: true }),
        signal: okController.signal,
        timeoutMs: 1000
      });
      expect(okRes.status).toBe(200);
      expect(vi.getTimerCount()).toBe(0);
      okController.abort();
      await expect(okRes.text()).rejects.toMatchObject({ name: 'AbortError' });

      const hungTransport = createMobileHttpTransport({
        native: true,
        capacitorHttp: { request: () => new Promise<CapHttpResponse>(() => undefined) },
        fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
      });

      const timeoutPromise = hungTransport.stream({
        url: 'https://api.deepseek.com/v1/chat/completions',
        method: 'POST',
        body: JSON.stringify({ stream: true }),
        timeoutMs: 50
      });
      const timeoutAssertion = expect(timeoutPromise).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(50);
      await timeoutAssertion;
      expect(vi.getTimerCount()).toBe(0);

      const abortController = new AbortController();
      const abortPromise = hungTransport.stream({
        url: 'https://api.deepseek.com/v1/chat/completions',
        method: 'POST',
        body: JSON.stringify({ stream: true }),
        signal: abortController.signal,
        timeoutMs: 5000
      });
      const abortAssertion = expect(abortPromise).rejects.toMatchObject({ name: 'AbortError' });
      abortController.abort();
      await abortAssertion;
      expect(vi.getTimerCount()).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (originalTimeout) Object.defineProperty(AbortSignal, 'timeout', originalTimeout);
      else delete (AbortSignal as unknown as Record<string, unknown>).timeout;
      if (originalAny) Object.defineProperty(AbortSignal, 'any', originalAny);
      else delete (AbortSignal as unknown as Record<string, unknown>).any;
      vi.useRealTimers();
    }
  });

  it('keeps non-native transport streaming on fetch and leaves createMobileFetch SSE routing unchanged', async () => {
    const encoder = new TextEncoder();
    const fetchSpy = vi.fn(async () => {
      const sse = 'data: {"choices":[{"delta":{"content":"浏览器流式"}}]}\n\ndata: [DONE]\n\n';
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sse.slice(0, 17)));
            controller.enqueue(encoder.encode(sse.slice(17)));
            controller.close();
          }
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });
    const capSpy = vi.fn(
      async (_options: HttpOptions): Promise<CapHttpResponse> =>
        capResponse({ status: 200, headers: { 'content-type': 'application/json' }, data: '{"ok":true}' })
    );
    const transport = createMobileHttpTransport({
      native: false,
      capacitorHttp: { request: capSpy },
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });
    const events: string[] = [];
    const result = await streamAiCompletion(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test-browser-key', model: 'deepseek-flash' },
      { messages: [{ role: 'user', content: 'hi' }], transport, onDelta: (text) => events.push(text), timeoutMs: 5000 }
    );
    expect(capSpy).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(events.join('')).toBe('浏览器流式');
    expect(result.text).toBe('浏览器流式');

    const nativeFetch = createMobileFetch({
      native: true,
      capacitorHttp: { request: capSpy },
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });
    const rest = await nativeFetch('https://api.example.com/api/v1/sync/preflight', {
      method: 'POST',
      body: JSON.stringify({ protocolVersion: 3 })
    });
    expect(await rest.json()).toEqual({ ok: true });
    expect(capSpy).toHaveBeenCalledTimes(1);

    await nativeFetch('https://api.example.com/api/v1/ai/interpret', {
      method: 'POST',
      headers: { Accept: 'text/event-stream' },
      body: JSON.stringify({ stream: true })
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
