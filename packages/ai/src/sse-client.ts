/**
 * 平台无关的服务端 SSE 帧解析器：兼容 `ReadableStream<Uint8Array>` 字节流与已解码/字节块异步迭代器，
 * 处理 CRLF/LF、跨 chunk 残行、空行分帧、多行 `data:` 拼接、注释与 `data: ping` 心跳、`[DONE]` 终止、
 * EOF 残帧不抛 SyntaxError，以及回调抛错时取消并释放底层 reader。
 */

/** 服务端 SSE 输入源：Fetch 响应体、字符串块迭代器或字节块迭代器。 */
export type SseStreamSource =
  | ReadableStream<Uint8Array>
  | AsyncIterable<string | Uint8Array>
  | Iterable<string | Uint8Array>;

/** SSE 解析选项。 */
export interface ConsumeSseStreamOptions<T> {
  /** 取消信号；触发时取消 reader 并抛出 AbortError。 */
  signal?: AbortSignal;
  /** 自定义 `data:` 载荷解析；返回 null/undefined 时丢弃该帧，默认解析 JSON 对象并忽略非 JSON 心跳。 */
  parse?: (data: string) => T | null | undefined;
}

/**
 * 默认载荷解析：仅接受 JSON 对象（服务端 `AiSseEvent` 均为对象），非 JSON 文本视为心跳并跳过。
 *
 * @param data 合并后的 `data:` 载荷文本
 * @returns 解析后的对象，或 null 表示丢弃
 */
function parseJsonObjectPayload<T>(data: string): T | null {
  const text = data.trim();
  if (!text || text === 'ping' || text === '[DONE]' || !text.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

/**
 * 把异构输入统一为字符串/字节块异步迭代器，并在任何退出路径（完成、[DONE]、回调抛错、取消）
 * 取消并释放 ReadableStream reader。
 *
 * @param source SSE 输入源
 * @param signal 可选取消信号
 * @returns 字符串或字节块异步迭代器
 */
async function* readSseChunks(
  source: SseStreamSource,
  signal?: AbortSignal
): AsyncIterable<string | Uint8Array> {
  const stream = source as ReadableStream<Uint8Array>;
  if (typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
    };
    if (signal) {
      if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {
          // 流已取消时 releaseLock 可能失败，忽略
        }
        throw new DOMException('AI 流式生成已中止', 'AbortError');
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      while (true) {
        if (signal?.aborted) throw new DOMException('AI 流式生成已中止', 'AbortError');
        const { done, value } = await reader.read();
        if (signal?.aborted) throw new DOMException('AI 流式生成已中止', 'AbortError');
        if (done) break;
        if (value) yield value;
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      await reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        // 仍有未决读取请求时 releaseLock 会抛错，此时底层流已取消，忽略锁释放失败
      }
    }
    return;
  }
  for await (const chunk of source as AsyncIterable<string | Uint8Array>) {
    if (signal?.aborted) throw new DOMException('AI 流式生成已中止', 'AbortError');
    yield chunk;
  }
}

/**
 * 逐帧消费服务端 SSE 流，按顺序 await 事件回调。
 *
 * @param source SSE 输入源（ReadableStream 或字符串/字节块异步迭代器）
 * @param onEvent 事件回调（可异步；抛错时取消 reader 并释放锁后向上抛出）
 * @param options 取消信号与自定义解析器
 */
export async function consumeSseStream<T = unknown>(
  source: SseStreamSource,
  onEvent: (event: T) => void | Promise<void>,
  options: ConsumeSseStreamOptions<T> = {}
): Promise<void> {
  const parse = options.parse ?? parseJsonObjectPayload<T>;
  const decoder = new TextDecoder('utf-8');
  let lineBuffer = '';
  let pendingCr = false;
  let dataLines: string[] = [];
  let stopped = false;

  /**
   * 处理一行 SSE 文本：空行分帧并分发 `data:` 载荷，`:` 注释行与非 `data:` 字段忽略。
   *
   * @param line 不含行尾换行的单行文本
   * @returns 是否收到 `[DONE]` 终止标记
   */
  const handleLine = async (line: string): Promise<boolean> => {
    if (line === '') {
      if (dataLines.length === 0) return false;
      const payload = dataLines.join('\n');
      dataLines = [];
      if (payload === '[DONE]') return true;
      if (!payload || payload === 'ping') return false;
      const parsed = parse(payload);
      if (parsed === null || parsed === undefined) return false;
      await onEvent(parsed);
      return false;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    }
    return false;
  };

  /**
   * 按 `\r\n` / `\n` / `\r` 切分文本块并逐行处理，保留未完成的尾行。
   *
   * @param text 新解码出的文本块
   */
  const feed = async (text: string): Promise<void> => {
    for (let i = 0; i < text.length; i += 1) {
      const ch = text.charAt(i);
      if (ch === '\r') {
        if (i + 1 < text.length) {
          if (text.charAt(i + 1) === '\n') i += 1;
        } else {
          pendingCr = true;
        }
        if (await handleLine(lineBuffer)) {
          stopped = true;
          return;
        }
        lineBuffer = '';
        continue;
      }
      if (ch === '\n') {
        if (pendingCr) {
          pendingCr = false;
          continue;
        }
        if (await handleLine(lineBuffer)) {
          stopped = true;
          return;
        }
        lineBuffer = '';
        continue;
      }
      pendingCr = false;
      lineBuffer += ch;
    }
  };

  for await (const chunk of readSseChunks(source, options.signal)) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (!text) continue;
    await feed(text);
    if (stopped) return;
  }
  if (stopped) return;
  const tail = decoder.decode();
  if (tail) await feed(tail);
  if (stopped) return;
  // EOF 仅补发已完整结束（以换行结尾、无残行）且缺少末尾空行的最后一帧；残行直接丢弃，绝不解析半截 JSON。
  if (lineBuffer === '' && dataLines.length > 0) {
    await handleLine('');
  }
}
