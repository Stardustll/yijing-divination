import {
  Capacitor,
  CapacitorHttp,
  type HttpOptions,
  type HttpResponse as CapHttpResponse
} from '@capacitor/core';
import { createFetchTransport, type HttpTransport } from '@yijing/ai';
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

/**
 * Build an `@yijing/ai` `HttpTransport` combining CORS-free `CapacitorHttp` for JSON requests
 * with chunk-buffered streaming `fetch` for real-time SSE token delivery.
 *
 * @param options Mobile HTTP adapter configuration.
 * @returns `@yijing/ai` `HttpTransport`.
 */
export function createMobileHttpTransport(options: CreateMobileHttpOptions = {}): HttpTransport {
  const mobileFetch = createMobileFetch(options);
  const streamFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const requestTransport = createFetchTransport(mobileFetch);
  const streamTransport = createFetchTransport(streamFetch);

  return {
    request: (req) => requestTransport.request(req),
    stream: (req) => streamTransport.stream(req)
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
