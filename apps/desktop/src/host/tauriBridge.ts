import { Channel, invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import {
  sanitizeSecretText,
  type HttpRequestOptions,
  type HttpResponse,
  type HttpStreamResponse,
  type HttpTransport
} from '@yijing/ai';
import type { SqlExecuteResult, SqlExecutor, SqlParam } from '@yijing/sync';

/** Rust `db_execute` / `db_batch_transaction` 写入结果。 */
export interface DbExecuteResult extends SqlExecuteResult {
  changes: number;
  lastInsertRowid: number;
}

/** 单条 SQL 语句及其绑定参数。 */
export interface SqlStatement {
  sql: string;
  params?: readonly SqlParam[];
}

/** 由 Rust 层从 OS Keyring 注入请求头的声明（密钥不进入前端日志）。 */
export interface VaultHeaderInjection {
  headerName: string;
  vaultKey: string;
  prefix?: string;
}

/** Rust `http_request` 入参结构。 */
export interface RustHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  timeoutMs?: number;
  responseMode?: 'text' | 'base64';
  vaultHeaders?: VaultHeaderInjection[];
}

/** Rust `http_request` 返回结构。 */
export interface RustHttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
  bodyBase64: string;
}

/** Rust `http_stream_start` 入参结构。 */
export interface RustStreamRequest {
  streamId?: string;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  vaultHeaders?: VaultHeaderInjection[];
}

/** Rust `http_stream_start` 返回的流标识。 */
export interface StreamStartAck {
  streamId: string;
}

/** Rust `Channel<StreamChunk>` 推送的流式事件帧。 */
export type RustStreamChunk =
  | { type: 'meta'; streamId: string; status: number; ok: boolean; headers: Record<string, string> }
  | { type: 'data'; streamId: string; chunk: string }
  | { type: 'done'; streamId: string }
  | { type: 'aborted'; streamId: string }
  | { type: 'error'; streamId: string; error: string };

/** 桌面窗口状态快照。 */
export interface WindowStateSnapshot {
  maximized: boolean;
  alwaysOnTop: boolean;
}

/** 强类型 Tauri 2 IPC 桥接接口（覆盖 SQLite WAL、OS Keyring、CORS-Free HTTP/SSE、窗口与对话框）。 */
export interface TauriBridge {
  readonly runtime: 'tauri' | 'browser-fallback';
  dbQuery<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
  dbExecute(sql: string, params?: readonly SqlParam[]): Promise<DbExecuteResult>;
  dbBatchTransaction(statements: readonly SqlStatement[]): Promise<DbExecuteResult[]>;

  vaultGet(key: string): Promise<string | null>;
  vaultSet(key: string, value: string): Promise<void>;
  vaultDelete(key: string): Promise<boolean>;

  httpRequest(req: RustHttpRequest): Promise<RustHttpResponse>;
  httpStreamStart(
    req: RustStreamRequest,
    onChunk: (chunk: RustStreamChunk) => void
  ): Promise<StreamStartAck>;
  httpStreamAbort(streamId: string): Promise<boolean>;

  windowMinimize(): Promise<void>;
  windowToggleMaximize(): Promise<boolean>;
  windowClose(): Promise<void>;
  windowTogglePin(): Promise<boolean>;
  windowStartDrag(): Promise<void>;
  windowState(): Promise<WindowStateSnapshot>;

  openDataDir(): Promise<string>;
  openExternalUrl(url: string): Promise<void>;
  writeTextFile(path: string, content: string): Promise<void>;
  readTextFile(path: string): Promise<string>;
  saveArchiveDialog(
    defaultPath?: string,
    filters?: Array<{ name: string; extensions: string[] }>
  ): Promise<string | null>;
  openArchiveDialog(
    filters?: Array<{ name: string; extensions: string[] }>
  ): Promise<string | null>;
}

/** 可选测试注入参数（支持 Vitest 注入 mock `invoke` 与 `Channel`）。 */
export interface CreateTauriBridgeOptions {
  invokeImpl?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  createChannel?: (onMessage: (chunk: RustStreamChunk) => void) => unknown;
  dialogImpl?: {
    save: (defaultPath?: string) => Promise<string | null>;
    open: () => Promise<string | null>;
  };
}

/**
 * 检测当前是否运行在 Tauri 2 原生 WebView 宿主环境中。
 *
 * @returns 是否具备 `__TAURI_INTERNALS__` 原生 IPC 运行时
 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function serializeSqlParams(params?: readonly SqlParam[]): unknown[] {
  if (!params || params.length === 0) return [];
  return params.map((item) => (item instanceof Uint8Array ? Array.from(item) : item));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return globalThis.btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const binary = globalThis.atob(encoded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) out[key] = String(value);
  }
  return out;
}

/**
 * 将桥接层错误统一脱敏，保留 AbortError 语义与非敏感错误细节。
 *
 * @param err 原始错误对象
 * @returns 脱敏后的 Error
 */
function toSanitizedBridgeError(err: unknown): Error {
  const raw = err as { name?: string; message?: string } | null;
  if (raw?.name === 'AbortError' || raw?.name === 'TimeoutError') return err as Error;
  const next = new Error(sanitizeSecretText(raw?.message ?? String(err)));
  if (raw?.name) next.name = raw.name;
  return next;
}

/**
 * 创建强类型 Tauri 2 IPC 桥接实例：
 * - 在 Tauri 2 桌面运行时（或测试注入 `invokeImpl` 时）调用原生 Rust 命令与 `Channel`；
 * - 在纯浏览器预览兜底模式下提供轻量内存密钥库与浏览器 `fetch` 回退。
 *
 * @param options 可选的测试 `invoke` / `Channel` / 对话框覆盖实现
 * @returns `TauriBridge` 实例
 */
export function createTauriBridge(options: CreateTauriBridgeOptions = {}): TauriBridge {
  const useIpc = Boolean(options.invokeImpl) || isTauriRuntime();
  const callInvoke = options.invokeImpl ?? ((cmd: string, args?: Record<string, unknown>) => invoke(cmd, args));
  const buildChannel =
    options.createChannel ??
    ((onMessage: (chunk: RustStreamChunk) => void) => {
      const ch = new Channel<RustStreamChunk>();
      ch.onmessage = onMessage;
      return ch;
    });

  if (useIpc) {
    return {
      runtime: 'tauri',
      dbQuery: <T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]) =>
        callInvoke<T[]>('db_query', { sql, params: serializeSqlParams(params) }),
      dbExecute: (sql: string, params?: readonly SqlParam[]) =>
        callInvoke<DbExecuteResult>('db_execute', { sql, params: serializeSqlParams(params) }),
      dbBatchTransaction: (statements: readonly SqlStatement[]) =>
        callInvoke<DbExecuteResult[]>('db_batch_transaction', {
          statements: statements.map((s) => ({ sql: s.sql, params: serializeSqlParams(s.params) }))
        }),

      vaultGet: (key: string) => callInvoke<string | null>('vault_get', { key }),
      vaultSet: (key: string, value: string) => callInvoke<void>('vault_set', { key, value }),
      vaultDelete: (key: string) => callInvoke<boolean>('vault_delete', { key }),

      httpRequest: async (req: RustHttpRequest) => {
        try {
          return await callInvoke<RustHttpResponse>('http_request', { req });
        } catch (err) {
          throw toSanitizedBridgeError(err);
        }
      },
      httpStreamStart: async (req: RustStreamRequest, onChunk: (chunk: RustStreamChunk) => void) => {
        const onEvent = buildChannel(onChunk);
        try {
          return await callInvoke<StreamStartAck>('http_stream_start', { req, onEvent });
        } catch (err) {
          throw toSanitizedBridgeError(err);
        }
      },
      httpStreamAbort: (streamId: string) => callInvoke<boolean>('http_stream_abort', { streamId }),

      windowMinimize: () => callInvoke<void>('desktop_window_minimize'),
      windowToggleMaximize: () => callInvoke<boolean>('desktop_window_toggle_maximize'),
      windowClose: () => callInvoke<void>('desktop_window_close'),
      windowTogglePin: () => callInvoke<boolean>('desktop_window_toggle_pin'),
      windowStartDrag: () => callInvoke<void>('desktop_window_start_drag'),
      windowState: () => callInvoke<WindowStateSnapshot>('desktop_window_state'),

      openDataDir: () => callInvoke<string>('desktop_open_data_dir'),
      openExternalUrl: (url: string) => callInvoke<void>('desktop_open_url', { url }),
      writeTextFile: (path: string, content: string) =>
        callInvoke<void>('desktop_write_text_file', { path, content }),
      readTextFile: (path: string) => callInvoke<string>('desktop_read_text_file', { path }),
      saveArchiveDialog: async (
        defaultPath?: string,
        filters?: Array<{ name: string; extensions: string[] }>
      ) => {
        if (options.dialogImpl) return options.dialogImpl.save(defaultPath);
        const picked = await saveDialog({
          defaultPath: defaultPath ?? 'yijing-backup.yijing',
          filters: filters ?? [{ name: '易道卷宗档案', extensions: ['yijing', 'json'] }]
        });
        return typeof picked === 'string' ? picked : null;
      },
      openArchiveDialog: async (filters?: Array<{ name: string; extensions: string[] }>) => {
        if (options.dialogImpl) return options.dialogImpl.open();
        const picked = await openDialog({
          multiple: false,
          filters: filters ?? [{ name: '易道卷宗档案', extensions: ['yijing', 'json'] }]
        });
        return typeof picked === 'string' ? picked : null;
      }
    };
  }

  // 非 Tauri 环境下的最小预览兜底（仅用于本地 `vite dev` 无原生壳调试）
  const memVault = new Map<string, string>();
  const activeAborts = new Map<string, AbortController>();
  let streamSeq = 1;

  return {
    runtime: 'browser-fallback',
    dbQuery: () => Promise.reject(new Error('当前未运行在 Tauri 2 原生环境，缺少本地 SQLite 桥接')),
    dbExecute: () => Promise.reject(new Error('当前未运行在 Tauri 2 原生环境，缺少本地 SQLite 桥接')),
    dbBatchTransaction: () => Promise.reject(new Error('当前未运行在 Tauri 2 原生环境，缺少本地 SQLite 桥接')),
    vaultGet: async (key) => memVault.get(key) ?? null,
    vaultSet: async (key, value) => {
      memVault.set(key, value);
    },
    vaultDelete: async (key) => memVault.delete(key),
    async httpRequest(req) {
      let res: Response;
      try {
        res = await globalThis.fetch(req.url, {
          method: req.method ?? 'GET',
          headers: req.headers,
          body: req.body,
          redirect: 'error'
        });
      } catch (err) {
        throw toSanitizedBridgeError(err);
      }
      const text = await res.text();
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return {
        status: res.status,
        ok: res.ok,
        headers,
        body: text,
        bodyBase64: bytesToBase64(new TextEncoder().encode(text))
      };
    },
    async httpStreamStart(req, onChunk) {
      const streamId = req.streamId ?? `browser-stream-${streamSeq++}`;
      const ctrl = new AbortController();
      activeAborts.set(streamId, ctrl);
      void (async () => {
        try {
          const res = await globalThis.fetch(req.url, {
            method: req.method ?? 'POST',
            headers: req.headers,
            body: req.body,
            signal: ctrl.signal,
            redirect: 'error'
          });
          const headers: Record<string, string> = {};
          res.headers.forEach((v, k) => {
            headers[k.toLowerCase()] = v;
          });
          onChunk({ type: 'meta', streamId, status: res.status, ok: res.ok, headers });
          if (res.body) {
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              const text = decoder.decode(value, { stream: true });
              if (text) onChunk({ type: 'data', streamId, chunk: text });
            }
            const tail = decoder.decode();
            if (tail) onChunk({ type: 'data', streamId, chunk: tail });
          }
          onChunk({ type: 'done', streamId });
        } catch (err) {
          if (ctrl.signal.aborted) {
            onChunk({ type: 'aborted', streamId });
          } else {
            onChunk({
              type: 'error',
              streamId,
              error: sanitizeSecretText(err instanceof Error ? err.message : String(err))
            });
          }
        } finally {
          activeAborts.delete(streamId);
        }
      })();
      return { streamId };
    },
    async httpStreamAbort(streamId) {
      const ctrl = activeAborts.get(streamId);
      if (!ctrl) return false;
      ctrl.abort();
      activeAborts.delete(streamId);
      return true;
    },
    windowMinimize: async () => {},
    windowToggleMaximize: async () => false,
    windowClose: async () => {},
    windowTogglePin: async () => false,
    windowStartDrag: async () => {},
    windowState: async () => ({ maximized: false, alwaysOnTop: false }),
    openDataDir: async () => '',
    openExternalUrl: async () => {},
    writeTextFile: () => Promise.reject(new Error('当前未运行在 Tauri 2 原生环境，缺少本地文件写入桥接')),
    readTextFile: () => Promise.reject(new Error('当前未运行在 Tauri 2 原生环境，缺少本地文件读取桥接')),
    saveArchiveDialog: async () => null,
    openArchiveDialog: async () => null
  };
}

/**
 * 基于 Tauri Rust `rusqlite` WAL 命令构造 `@yijing/sync` 兼容的 `SqlExecutor`，
 * 将顶层 `query()`、`execute()` 与 `transaction()` 统一串行化到 `txChain`，
 * 避免独立读写插入进行中的 `BEGIN IMMEDIATE` 事务；事务回调收到直连事务作用域 `tx`。
 *
 * @param bridge Tauri 2 IPC 桥接实例
 * @returns 可直接注入 `SqlLocalRepository` 的 `SqlExecutor`
 */
export function createTauriSqlExecutor(bridge: TauriBridge): SqlExecutor {
  let txChain: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(run: () => Promise<T>): Promise<T> => {
    const next = txChain.then(run, run);
    txChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const txExecutor: SqlExecutor = {
    query: <T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]) =>
      bridge.dbQuery<T>(sql, params),
    execute: (sql: string, params?: readonly SqlParam[]) => bridge.dbExecute(sql, params),
    transaction: <T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> => fn(txExecutor)
  };

  return {
    query: <T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]) =>
      enqueue(() => bridge.dbQuery<T>(sql, params)),
    execute: (sql: string, params?: readonly SqlParam[]) =>
      enqueue(() => bridge.dbExecute(sql, params)),
    transaction: <T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> =>
      enqueue(async () => {
        await bridge.dbExecute('BEGIN IMMEDIATE');
        try {
          const result = await fn(txExecutor);
          await bridge.dbExecute('COMMIT');
          return result;
        } catch (err) {
          await bridge.dbExecute('ROLLBACK').catch(() => {});
          throw err;
        }
      })
  };
}

/**
 * 基于 Rust `http_request` 构造无 CORS 限制的 `fetch` 实现，
 * 供 `ServerSyncEngine`、`WebDavSyncTransport`、`S3SyncTransport` 及服务端 REST 接口直接复用。
 *
 * @param bridge Tauri 2 IPC 桥接实例
 * @returns 兼容标准 `fetch` 签名的函数
 */
export function createTauriFetch(bridge: TauriBridge): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (init?.signal?.aborted) {
      throw new DOMException('请求已中止', 'AbortError');
    }
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const headers = normalizeHeaders(init?.headers ?? (input instanceof Request ? input.headers : undefined));

    let body: string | undefined;
    let bodyBase64: string | undefined;
    const rawBody = init?.body;
    if (typeof rawBody === 'string') {
      body = rawBody;
    } else if (rawBody instanceof Uint8Array) {
      bodyBase64 = bytesToBase64(rawBody);
    } else if (rawBody instanceof ArrayBuffer) {
      bodyBase64 = bytesToBase64(new Uint8Array(rawBody));
    } else if (rawBody instanceof URLSearchParams) {
      body = rawBody.toString();
    }

    let res: RustHttpResponse;
    try {
      res = await bridge.httpRequest({ url, method, headers, body, bodyBase64 });
    } catch (err) {
      throw toSanitizedBridgeError(err);
    }
    if (init?.signal?.aborted) {
      throw new DOMException('请求已中止', 'AbortError');
    }
    const emptyStatus = res.status === 204 || res.status === 205 || res.status === 304;
    const responseBody = emptyStatus
      ? null
      : res.bodyBase64
        ? base64ToBytes(res.bodyBase64)
        : res.body;
    return new Response(responseBody, { status: res.status, headers: res.headers });
  }) as typeof globalThis.fetch;
}

/**
 * 基于 Rust `http_request` 与 `http_stream_start` Tauri Channel 构造 `@yijing/ai` `HttpTransport`：
 * - 完全绕过 WebView CORS，支持直连任意 OpenAI / Anthropic / Gemini / Ollama 端点与自建服务端 SSE；
 * - 支持 `AbortSignal` 实时触发 `http_stream_abort` 中断底层 Rust TCP 流；
 * - 支持按需注入 `vaultHeaders`，由 Rust 侧直接从 OS Keyring 装配密钥头，前端日志零明文泄漏。
 *
 * @param bridge Tauri 2 IPC 桥接实例
 * @param vaultHeaders 可选的 OS Keyring 请求头注入规则
 * @returns 兼容 `@yijing/ai` 的 `HttpTransport`
 */
export function createTauriAiTransport(
  bridge: TauriBridge,
  vaultHeaders?: readonly VaultHeaderInjection[]
): HttpTransport {
  const resolvedVaultHeaders = vaultHeaders ? [...vaultHeaders] : undefined;

  return {
    async request(options: HttpRequestOptions): Promise<HttpResponse> {
      if (options.signal?.aborted) {
        throw new DOMException('AI 请求已中止', 'AbortError');
      }
      let res: RustHttpResponse;
      try {
        res = await bridge.httpRequest({
          url: options.url,
          method: options.method ?? 'GET',
          headers: options.headers,
          body: options.body,
          timeoutMs: options.timeoutMs,
          vaultHeaders: resolvedVaultHeaders
        });
      } catch (err) {
        throw toSanitizedBridgeError(err);
      }
      return {
        status: res.status,
        ok: res.ok,
        headers: res.headers,
        text: async () => res.body,
        json: async <T = unknown>() => JSON.parse(res.body) as T
      };
    },

    async stream(options: HttpRequestOptions): Promise<HttpStreamResponse> {
      if (options.signal?.aborted) {
        throw new DOMException('AI 流式生成已中止', 'AbortError');
      }

      const streamId = `desktop-stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const queue: Array<
        { kind: 'chunk'; value: string } | { kind: 'done' } | { kind: 'error'; error: Error }
      > = [];
      let waiter: (() => void) | null = null;
      let settledMeta = false;
      let finished = false;
      let resolveMeta!: (meta: { status: number; ok: boolean; headers: Record<string, string> }) => void;
      let rejectMeta!: (err: Error) => void;
      const metaPromise = new Promise<{ status: number; ok: boolean; headers: Record<string, string> }>(
        (resolve, reject) => {
          resolveMeta = resolve;
          rejectMeta = reject;
        }
      );
      // Prevent unhandled rejection if signal aborts before `await metaPromise`.
      metaPromise.catch(() => {});

      const notify = () => {
        if (waiter) {
          const fn = waiter;
          waiter = null;
          fn();
        }
      };

      const pushItem = (
        item: { kind: 'chunk'; value: string } | { kind: 'done' } | { kind: 'error'; error: Error }
      ) => {
        queue.push(item);
        if (item.kind !== 'chunk') finished = true;
        notify();
      };

      const onAbort = () => {
        const abortErr = new DOMException('AI 流式生成已中止', 'AbortError');
        void bridge.httpStreamAbort(streamId).catch(() => {});
        if (!settledMeta) {
          settledMeta = true;
          rejectMeta(abortErr);
        }
        if (!finished) {
          pushItem({ kind: 'error', error: abortErr });
        }
      };

      const signal = options.signal;
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      let ack: StreamStartAck;
      try {
        ack = await bridge.httpStreamStart(
          {
            streamId,
            url: options.url,
            method: options.method ?? 'POST',
            headers: options.headers,
            body: options.body,
            timeoutMs: options.timeoutMs,
            vaultHeaders: resolvedVaultHeaders
          },
          (frame) => {
          if (frame.type === 'meta') {
            if (!settledMeta) {
              settledMeta = true;
              resolveMeta({ status: frame.status, ok: frame.ok, headers: frame.headers });
            }
          } else if (frame.type === 'data') {
            if (frame.chunk) pushItem({ kind: 'chunk', value: frame.chunk });
          } else if (frame.type === 'done') {
            if (!settledMeta) {
              settledMeta = true;
              resolveMeta({ status: 200, ok: true, headers: {} });
            }
            pushItem({ kind: 'done' });
            signal?.removeEventListener('abort', onAbort);
          } else if (frame.type === 'aborted') {
            const abortErr = new DOMException('AI 流式生成已中止', 'AbortError');
            if (!settledMeta) {
              settledMeta = true;
              rejectMeta(abortErr);
            }
            if (!finished) pushItem({ kind: 'error', error: abortErr });
            signal?.removeEventListener('abort', onAbort);
          } else if (frame.type === 'error') {
            const err = toSanitizedBridgeError(new Error(frame.error));
            if (!settledMeta) {
              settledMeta = true;
              rejectMeta(err);
            }
            if (!finished) pushItem({ kind: 'error', error: err });
            signal?.removeEventListener('abort', onAbort);
          }
        }
        );
      } catch (err) {
        signal?.removeEventListener('abort', onAbort);
        throw toSanitizedBridgeError(err);
      }

      // Re-check abort in case signal fired during invoke setup
      if (signal?.aborted) {
        void bridge.httpStreamAbort(ack.streamId).catch(() => {});
        throw new DOMException('AI 流式生成已中止', 'AbortError');
      }

      const meta = await metaPromise;

      const streamGenerator = async function* (): AsyncIterable<string> {
        try {
          while (true) {
            if (queue.length === 0) {
              if (finished) break;
              await new Promise<void>((resolve) => {
                waiter = resolve;
              });
              continue;
            }
            const next = queue.shift()!;
            if (next.kind === 'chunk') {
              yield next.value;
            } else if (next.kind === 'done') {
              break;
            } else {
              throw next.error;
            }
          }
        } finally {
          signal?.removeEventListener('abort', onAbort);
          if (!finished) {
            void bridge.httpStreamAbort(ack.streamId).catch(() => {});
          }
        }
      };

      return {
        status: meta.status,
        ok: meta.ok,
        headers: meta.headers,
        stream: streamGenerator,
        async text(): Promise<string> {
          let buf = '';
          for await (const piece of streamGenerator()) {
            buf += piece;
          }
          return buf;
        }
      };
    }
  };
}
