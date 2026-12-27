import {
  Capacitor,
  CapacitorHttp,
  type HttpOptions,
  type HttpResponse as CapHttpResponse
} from '@capacitor/core';
import {
  createFetchTransport,
  type HttpRequestOptions,
  type HttpStreamResponse,
  type HttpTransport
} from '@yijing/ai';
import type { AiSseEvent } from '@yijing/contracts';

/** Minimal CapacitorHttp surface required by the CORS-free mobile HTTP adapter. */
export interface CapacitorHttpLike {
  request(options: HttpOptions): Promise<CapHttpResponse>;
}

/** Options for creating the mobile CORS-free `fetch` and `@yijing/ai` `HttpTransport`. */
export interface CreateMobileHttpOptions {
  native?: boolean;
  capacitorHttp?: CapacitorHttpLike;
  fetchImpl?: typeof globalThis.fetch;
}

function normalizeHeaders(input?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  if (input instanceof Headers) {
    input.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(input)) {
    for (const [key, value] of input) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) out[key] = String(value);
  }
  return out;
}

function serializeRequestBody(body: BodyInit | null | undefined): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
  if (body instanceof URLSearchParams) return body.toString();
  return String(body);
}

function isStreamingRequest(url: string, headers: Record<string, string>, body?: string): boolean {
  const accept = Object.entries(headers).find(([k]) => k.toLowerCase() === 'accept')?.[1] ?? '';
  if (accept.includes('text/event-stream')) return true;
  if (/\/api\/v1\/ai\/(interpret|followup)(?:\?|$)/i.test(url)) return true;
  if (url.includes('alt=sse')) return true;
  return Boolean(body && /"stream"\s*:\s*true/.test(body));
}

function buildResponseFromCapacitor(res: CapHttpResponse): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(res.headers ?? {})) {
    headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
  }
  const emptyStatus = res.status === 204 || res.status === 205 || res.status === 304;
  if (emptyStatus) {
    return new Response(null, { status: res.status, headers });
  }
  const textBody =
    res.data === undefined || res.data === null
      ? ''
      : typeof res.data === 'string'
        ? res.data
        : JSON.stringify(res.data);
  return new Response(textBody, { status: res.status, headers });
}

/**
 * Create a Fetch-compatible HTTP function that routes standard REST, WebDAV (`MKCOL`/`PROPFIND`/`PUT`/`GET`/`DELETE`),
 * and S3 SigV4 requests through native `CapacitorHttp` when running inside Android/iOS (bypassing WebView CORS),
 * while preserving incremental `ReadableStream` `fetch` for SSE streaming endpoints.
 *
 * @param options Native platform toggle, `CapacitorHttp` override, and streaming `fetch` override.
 * @returns Fetch-compatible HTTP client function.
 */
export function createMobileFetch(options: CreateMobileHttpOptions = {}): typeof globalThis.fetch {
  const useNative = options.native ?? Capacitor.isNativePlatform();
  const capHttp: CapacitorHttpLike = options.capacitorHttp ?? CapacitorHttp;
  const baseFetch: typeof globalThis.fetch =
    options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = normalizeHeaders(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    );
    const serializedBody = serializeRequestBody(init?.body);

    if (!useNative || isStreamingRequest(url, headers, serializedBody)) {
      return baseFetch(input, init);
    }

    if (init?.signal?.aborted) {
      throw new DOMException('请求已取消', 'AbortError');
    }

    const reqOptions: HttpOptions = {
      url,
      method,
      headers,
      responseType: 'text',
      disableRedirects: init?.redirect === 'error',
      ...(serializedBody !== undefined ? { data: serializedBody } : {})
    };
    const nativeResponse = await capHttp.request(reqOptions);
    if (init?.signal?.aborted) {
      throw new DOMException('请求已取消', 'AbortError');
    }
    return buildResponseFromCapacitor(nativeResponse);
  };
}

interface CombinedAbort {
  signal?: AbortSignal;
  cleanup: () => void;
}

function hasAbortSignalTimeout(): boolean {
  return (
    typeof AbortSignal !== 'undefined' &&
    typeof (AbortSignal as unknown as { timeout?: unknown }).timeout === 'function'
  );
}

function hasAbortSignalAny(): boolean {
  return (
    typeof AbortSignal !== 'undefined' &&
    typeof (AbortSignal as unknown as { any?: unknown }).any === 'function'
  );
}

function createTimeoutSignal(timeoutMs: number): CombinedAbort {
  if (hasAbortSignalTimeout()) {
    return { signal: AbortSignal.timeout(timeoutMs), cleanup: () => undefined };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('AI 流式请求超时', 'TimeoutError'));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer)
  };
}

function combineAbortSignals(signal?: AbortSignal, timeoutMs?: number): CombinedAbort {
  const timeout = timeoutMs && timeoutMs > 0 ? createTimeoutSignal(timeoutMs) : null;
  const timeoutSignal = timeout?.signal;
  const timeoutCleanup = timeout?.cleanup ?? (() => undefined);

  if (!signal && !timeoutSignal) return { signal: undefined, cleanup: () => undefined };
  if (!signal) return { signal: timeoutSignal, cleanup: timeoutCleanup };
  if (!timeoutSignal) return { signal, cleanup: () => undefined };
  if (hasAbortSignalAny()) {
    return { signal: AbortSignal.any([signal, timeoutSignal]), cleanup: timeoutCleanup };
  }

  const controller = new AbortController();
  const forward = (source: AbortSignal) => {
    if (controller.signal.aborted) return;
    if (source.reason !== undefined) controller.abort(source.reason);
    else controller.abort();
  };
  const onUserAbort = () => forward(signal);
  const onTimeoutAbort = () => forward(timeoutSignal);
  if (signal.aborted) {
    forward(signal);
  } else if (timeoutSignal.aborted) {
    forward(timeoutSignal);
  } else {
    signal.addEventListener('abort', onUserAbort, { once: true });
    timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      signal.removeEventListener('abort', onUserAbort);
      timeoutSignal.removeEventListener('abort', onTimeoutAbort);
      timeoutCleanup();
    }
  };
}

function createStreamAbortError(signal?: AbortSignal): DOMException {
  const reason = signal?.reason as { name?: unknown } | undefined;
  if (reason && typeof reason === 'object' && reason.name === 'TimeoutError') {
    return new DOMException('AI 流式请求超时', 'TimeoutError');
  }
  return new DOMException('AI 流式生成已中止', 'AbortError');
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  const abortSignal = signal;
  if (abortSignal.aborted) return Promise.reject(createStreamAbortError(abortSignal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      abortSignal.removeEventListener('abort', onAbort);
      reject(createStreamAbortError(abortSignal));
    };
    const cleanup = () => abortSignal.removeEventListener('abort', onAbort);
    abortSignal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err: unknown) => {
        cleanup();
        reject(err);
      }
    );
  });
}

function normalizeCapHeaders(input?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (value === undefined || value === null) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? (value as unknown[]).join(', ') : String(value);
  }
  return out;
}

function capResponseText(res: CapHttpResponse): string {
  if (res.data === undefined || res.data === null) return '';
  return typeof res.data === 'string' ? res.data : (JSON.stringify(res.data) ?? '');
}

function inferStreamContentType(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed || /^(?:data:|event:|:)/.test(trimmed)) return 'text/event-stream';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'application/json';
  return 'text/plain';
}

function splitPreservingLines(text: string): string[] {
  if (!text) return [];
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [text];
}

async function performNativeStream(
  capHttp: CapacitorHttpLike,
  request: HttpRequestOptions
): Promise<HttpStreamResponse> {
  const userSignal = request.signal;
  const combined = combineAbortSignals(userSignal, request.timeoutMs);
  const signal = combined.signal;
  const abortedSignal = (): AbortSignal | undefined => {
    if (userSignal?.aborted) return userSignal;
    if (signal?.aborted) return signal;
    return undefined;
  };
  const throwIfAborted = () => {
    const aborted = abortedSignal();
    if (aborted) throw createStreamAbortError(aborted);
  };

  try {
    throwIfAborted();
    const reqOptions: HttpOptions = {
      url: request.url,
      method: request.method ?? 'POST',
      headers: request.headers,
      responseType: 'text',
      disableRedirects: true,
      ...(request.body !== undefined ? { data: request.body } : {})
    };
    const nativeResponse = await raceWithAbort(capHttp.request(reqOptions), signal);
    throwIfAborted();

    const text = capResponseText(nativeResponse);
    const headers = normalizeCapHeaders(nativeResponse.headers);
    if (!headers['content-type']) {
      headers['content-type'] = inferStreamContentType(text);
    }
    const status = nativeResponse.status;

    return {
      status,
      ok: status >= 200 && status < 300,
      headers,
      text: async () => {
        throwIfAborted();
        return text;
      },
      async *stream(): AsyncIterable<string> {
        throwIfAborted();
        for (const chunk of splitPreservingLines(text)) {
          throwIfAborted();
          yield chunk;
        }
      }
    };
  } finally {
    combined.cleanup();
  }
}

/**
 * Build an `@yijing/ai` `HttpTransport` combining CORS-free `CapacitorHttp` for JSON requests
 * with native buffered SSE on Capacitor (bypassing WebView CORS) and incremental `fetch` on the web.
 *
 * @param options Mobile HTTP adapter configuration.
 * @returns `@yijing/ai` `HttpTransport`.
 */
export function createMobileHttpTransport(options: CreateMobileHttpOptions = {}): HttpTransport {
  const mobileFetch = createMobileFetch(options);
  const useNative = options.native ?? Capacitor.isNativePlatform();
  const capHttp: CapacitorHttpLike = options.capacitorHttp ?? CapacitorHttp;
  const streamFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const requestTransport = createFetchTransport(mobileFetch);
  const streamTransport = createFetchTransport(streamFetch);

  return {
    request: (req) => requestTransport.request(req),
    stream: (req) => (useNative ? performNativeStream(capHttp, req) : streamTransport.stream(req))
  };
}

/**
 * Consume an HTTP `text/event-stream` response across arbitrary UTF-8 and chunk boundaries,
 * parsing each `data:` frame into `@yijing/contracts` `AiSseEvent`.
 *
 * @param response Streaming `Response` object returned by `/api/v1/ai/interpret` or `/api/v1/ai/followup`.
 * @param onEvent Callback receiving each parsed `AiSseEvent`.
 * @param signal Optional `AbortSignal` cancelling stream reads cleanly.
 */
export async function consumeSseFrames(
  response: Response,
  onEvent: (event: AiSseEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  if (!response.body) {
    throw new Error('服务端未返回可读 SSE 流');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const emitFrame = (frame: string) => {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n');
    if (payload === '[DONE]') return;
    onEvent(JSON.parse(payload) as AiSseEvent);
  };

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => undefined);
      throw new DOMException('AI 流式生成已中止', 'AbortError');
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        throw new DOMException('AI 流式生成已中止', 'AbortError');
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        emitFrame(frame);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const frame of buffer.split(/\r?\n\r?\n/)) {
        emitFrame(frame);
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
