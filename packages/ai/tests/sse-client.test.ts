import { describe, expect, it, vi } from 'vitest';
import { consumeSseStream } from '../src/index.js';

/** Create a ReadableStream that emits the given text chunks, tracking cancel calls. */
function makeStream(chunks: string[], onCancel?: () => void): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]!));
        index += 1;
        return;
      }
      controller.close();
    },
    cancel() {
      onCancel?.();
    }
  });
}

/** Async iterable yielding pre-decoded string chunks. */
async function* stringChunks(chunks: string[]): AsyncIterable<string> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

describe('consumeSseStream', () => {
  it('parses CRLF and LF frames, split chunks, multi-line data, comments and ping heartbeats', async () => {
    const events: unknown[] = [];
    const stream = makeStream([
      ': keep-alive\r\n\r\n',
      'data: {"type":"meta","a":',
      '1}\r\n\r\n',
      'data: ping\n\n',
      'data: {"type":"delta",\ndata: "text":"hé"}\n\n',
      'data: {"type":"delta","text":"llo"}',
      '\r',
      '\n\r\n',
      'data: [DONE]\n\n',
      'data: {"type":"done","ignored":true}\n\n'
    ]);
    await consumeSseStream<{ type: string }>(stream, (event) => {
      events.push(event);
    });
    expect(events).toEqual([
      { type: 'meta', a: 1 },
      { type: 'delta', text: 'hé' },
      { type: 'delta', text: 'llo' }
    ]);
  });

  it('handles CRLF split across chunk boundaries and ignores non-JSON heartbeat payload', async () => {
    const events: unknown[] = [];
    await consumeSseStream<{ type: string }>(
      makeStream(['data: {"type":"meta"}\r', '\n\r', '\n', 'data: pong\r\n\r\n']),
      (event) => {
        events.push(event);
      }
    );
    expect(events).toEqual([{ type: 'meta' }]);
  });

  it('accepts async iterables of string or byte chunks and waits for async handlers in order', async () => {
    const order: string[] = [];
    const source = stringChunks(['data: {"type":"meta"}\n\n', 'data: {"type":"delta","text":"a"}\n\n']);
    await consumeSseStream<{ type: string }>(source, async (event) => {
      await Promise.resolve();
      order.push(event.type);
    });
    expect(order).toEqual(['meta', 'delta']);
  });

  it('drops incomplete EOF frames without throwing SyntaxError', async () => {
    const events: unknown[] = [];
    await consumeSseStream<{ type: string }>(
      makeStream(['data: {"type":"meta"}\n\n', 'data: {"type":"delta","text":"half']),
      (event) => {
        events.push(event);
      }
    );
    expect(events).toEqual([{ type: 'meta' }]);
  });

  it('emits a complete final frame that ends with a newline even without a trailing blank line', async () => {
    const events: unknown[] = [];
    await consumeSseStream<{ type: string }>(makeStream(['data: {"type":"done"}\n']), (event) => {
      events.push(event);
    });
    expect(events).toEqual([{ type: 'done' }]);
  });

  it('cancels the reader and releases its lock when onEvent throws', async () => {
    const onCancel = vi.fn();
    const stream = makeStream(['data: {"type":"meta"}\n\n', 'data: {"type":"delta"}\n\n'], onCancel);
    const originalGetReader = stream.getReader.bind(stream);
    let releaseCount = 0;
    vi.spyOn(stream, 'getReader').mockImplementation(() => {
      const reader = originalGetReader();
      vi.spyOn(reader, 'releaseLock').mockImplementation(() => {
        releaseCount += 1;
      });
      return reader;
    });

    await expect(
      consumeSseStream<{ type: string }>(stream, () => {
        throw new Error('callback-failed');
      })
    ).rejects.toThrow('callback-failed');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(releaseCount).toBe(1);
  });

  it('stops reading after [DONE] and releases the reader', async () => {
    const onCancel = vi.fn();
    const events: unknown[] = [];
    const stream = makeStream(
      ['data: {"type":"meta"}\n\n', 'data: [DONE]\n\n', 'data: {"type":"delta"}\n\n'],
      onCancel
    );
    await consumeSseStream<{ type: string }>(stream, (event) => {
      events.push(event);
    });
    expect(events).toEqual([{ type: 'meta' }]);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('throws AbortError when the signal is already aborted and cancels a reader aborted mid-stream', async () => {
    const events: unknown[] = [];
    const pre = new AbortController();
    pre.abort();
    await expect(
      consumeSseStream<{ type: string }>(makeStream(['data: {"type":"meta"}\n\n']), (event) => {
        events.push(event);
      }, { signal: pre.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(events).toEqual([]);

    const mid = new AbortController();
    const source: AsyncIterable<string> = {
      async *[Symbol.asyncIterator]() {
        yield 'data: {"type":"meta"}\n\n';
        mid.abort();
        yield 'data: {"type":"delta"}\n\n';
      }
    };
    await expect(
      consumeSseStream<{ type: string }>(
        source,
        (event) => {
          events.push(event);
        },
        { signal: mid.signal }
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(events).toEqual([{ type: 'meta' }]);
  });

  it('supports a custom parser via options.parse', async () => {
    const values: string[] = [];
    await consumeSseStream<string>(
      makeStream(['data: alpha\n\n', 'data: beta\n\n']),
      (event) => {
        values.push(event);
      },
      { parse: (data) => (data === 'beta' ? null : data.toUpperCase()) }
    );
    expect(values).toEqual(['ALPHA']);
  });
});
