/**
 * Pluggable isomorphic HTTP transport abstraction for `@yijing/ai`.
 * Enables the exact same AI adapter to run in Node 24, Browsers, Tauri Rust proxy, and Capacitor.
 */

export interface HttpRequestOptions {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface HttpStreamResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  text(): Promise<string>;
  stream(): AsyncIterable<string>;
}

export interface HttpTransport {
  request(options: HttpRequestOptions): Promise<HttpResponse>;
  stream(options: HttpRequestOptions): Promise<HttpStreamResponse>;
}

function combineSignals(signal?: AbortSignal, timeoutMs?: number): AbortSignal | undefined {
  const timeoutSignal = timeoutMs && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  if (signal && timeoutSignal) return AbortSignal.any([timeoutSignal, signal]);
  return signal ?? timeoutSignal;
}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

/**
 * Create a default isomorphic `HttpTransport` backed by standard Fetch API (`globalThis.fetch`).
 * Enforces `redirect: 'error'` to block open-redirect SSRF tricks and wires `AbortSignal` into chunk reading.
 *
 * @param customFetch Optional Fetch implementation override (useful for testing or custom runtimes).
 * @returns An `HttpTransport` implementation compatible with Node 24, Browsers, Tauri, and Capacitor.
 */
export function createFetchTransport(customFetch: typeof globalThis.fetch = globalThis.fetch): HttpTransport {
  return {
    async request(options: HttpRequestOptions): Promise<HttpResponse> {
      const signal = combineSignals(options.signal, options.timeoutMs);
      const res = await customFetch(options.url, {
        method: options.method ?? 'GET',
        headers: options.headers,
        body: options.body,
        redirect: 'error',
        signal
      });
      const headers = headersToRecord(res.headers);
      let cachedText: string | null = null;
      const readText = async (): Promise<string> => {
        if (cachedText === null) cachedText = await res.text();
        return cachedText;
      };
      return {
        status: res.status,
        ok: res.ok,
        headers,
        text: readText,
        async json<T = unknown>(): Promise<T> {
          return JSON.parse(await readText()) as T;
        }
      };
    },

    async stream(options: HttpRequestOptions): Promise<HttpStreamResponse> {
      const signal = combineSignals(options.signal, options.timeoutMs);
      const res = await customFetch(options.url, {
        method: options.method ?? 'POST',
        headers: options.headers,
        body: options.body,
        redirect: 'error',
        signal
      });
      const headers = headersToRecord(res.headers);
      return {
        status: res.status,
        ok: res.ok,
        headers,
        text: () => res.text(),
        async *stream(): AsyncIterable<string> {
          if (!res.body) return;
          const reader = res.body.getReader();
          const decoder = new TextDecoder('utf-8');
          const onAbort = () => {
            void reader.cancel().catch(() => {});
          };
          if (signal) {
            if (signal.aborted) {
              await reader.cancel().catch(() => {});
              throw new DOMException('AI 流式生成已中止', 'AbortError');
            }
            signal.addEventListener('abort', onAbort, { once: true });
          }
          try {
            while (true) {
              if (signal?.aborted) {
                throw new DOMException('AI 流式生成已中止', 'AbortError');
              }
              const { done, value } = await reader.read();
              if (signal?.aborted) {
                throw new DOMException('AI 流式生成已中止', 'AbortError');
              }
              if (done) break;
              const decoded = decoder.decode(value, { stream: true });
              if (decoded) yield decoded;
            }
            const trailing = decoder.decode();
            if (trailing) yield trailing;
          } finally {
            signal?.removeEventListener('abort', onAbort);
          }
        }
      };
    }
  };
}
