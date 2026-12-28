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

interface CombinedSignals {
  signal?: AbortSignal;
  cleanup: () => void;
}

function hasSignalTimeout(): boolean {
  return (
    typeof AbortSignal !== 'undefined' &&
    typeof (AbortSignal as unknown as { timeout?: unknown }).timeout === 'function'
  );
}

function hasSignalAny(): boolean {
  return (
    typeof AbortSignal !== 'undefined' &&
    typeof (AbortSignal as unknown as { any?: unknown }).any === 'function'
  );
}

function createTimeoutSignal(timeoutMs: number): CombinedSignals {
  if (hasSignalTimeout()) {
    return { signal: AbortSignal.timeout(timeoutMs), cleanup: () => undefined };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('AI 请求超时', 'TimeoutError'));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer)
  };
}

function combineSignals(signal?: AbortSignal, timeoutMs?: number): CombinedSignals {
  const timeout = timeoutMs && timeoutMs > 0 ? createTimeoutSignal(timeoutMs) : null;
  const timeoutSignal = timeout?.signal;
  const timeoutCleanup = timeout?.cleanup ?? (() => undefined);

  if (!signal && !timeoutSignal) return { signal: undefined, cleanup: () => undefined };
  if (!signal) return { signal: timeoutSignal, cleanup: timeoutCleanup };
  if (!timeoutSignal) return { signal, cleanup: () => undefined };
  if (hasSignalAny()) {
    return { signal: AbortSignal.any([timeoutSignal, signal]), cleanup: timeoutCleanup };
  }

  const userSignal = signal;
  const timerSignal = timeoutSignal;
  const controller = new AbortController();
  let cleaned = false;
  let onUserAbort: () => void = () => undefined;
  let onTimeoutAbort: () => void = () => undefined;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    userSignal.removeEventListener('abort', onUserAbort);
    timerSignal.removeEventListener('abort', onTimeoutAbort);
    timeoutCleanup();
  };
  const forward = (source: AbortSignal) => {
    if (controller.signal.aborted) return;
    if (source.reason !== undefined) controller.abort(source.reason);
    else controller.abort();
    cleanup();
  };
  onUserAbort = () => forward(userSignal);
  onTimeoutAbort = () => forward(timerSignal);
  if (userSignal.aborted) {
    forward(userSignal);
  } else if (timerSignal.aborted) {
    forward(timerSignal);
  } else {
    userSignal.addEventListener('abort', onUserAbort, { once: true });
    timerSignal.addEventListener('abort', onTimeoutAbort, { once: true });
  }
  return { signal: controller.signal, cleanup };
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
      const combined = combineSignals(options.signal, options.timeoutMs);
      const signal = combined.signal;
      let res: Response;
      try {
        res = await customFetch(options.url, {
          method: options.method ?? 'GET',
          headers: options.headers,
          body: options.body,
          redirect: 'error',
          signal
        });
      } catch (err) {
        combined.cleanup();
        throw err;
      }
      const headers = headersToRecord(res.headers);
      let cachedText: string | null = null;
      const readText = async (): Promise<string> => {
        try {
          if (cachedText === null) cachedText = await res.text();
          return cachedText;
        } finally {
          combined.cleanup();
        }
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
      const combined = combineSignals(options.signal, options.timeoutMs);
      const signal = combined.signal;
      let res: Response;
      try {
        res = await customFetch(options.url, {
          method: options.method ?? 'POST',
          headers: options.headers,
          body: options.body,
          redirect: 'error',
          signal
        });
      } catch (err) {
        combined.cleanup();
        throw err;
      }
      const headers = headersToRecord(res.headers);
      return {
        status: res.status,
        ok: res.ok,
        headers,
        text: async () => {
          try {
            return await res.text();
          } finally {
            combined.cleanup();
          }
        },
        async *stream(): AsyncIterable<string> {
          try {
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
          } finally {
            combined.cleanup();
          }
        }
      };
    }
  };
}
