// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  createTauriAiTransport,
  createTauriBridge,
  createTauriFetch,
  type RustStreamChunk
} from '../src/host/tauriBridge.js';

describe('Tauri bridge proxy hardening', () => {
  it('createTauriFetch decodes bodyBase64 when populated and uses text body otherwise', async () => {
    const binaryBytes = new Uint8Array([0x00, 0x01, 0xfe, 0xff]);
    const encoded = Buffer.from(binaryBytes).toString('base64');

    const bridge = createTauriBridge({
      invokeImpl: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
        if (cmd === 'http_request') {
          const req = args?.req as { url: string };
          if (req.url.endsWith('/bin')) {
            return {
              status: 200,
              ok: true,
              headers: { 'content-type': 'application/octet-stream' },
              body: '',
              bodyBase64: encoded
            } as T;
          }
          return {
            status: 200,
            ok: true,
            headers: { 'content-type': 'text/plain' },
            body: 'ok-text',
            bodyBase64: ''
          } as T;
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      }
    });

    const tauriFetch = createTauriFetch(bridge);
    const binRes = await tauriFetch('https://example.com/bin');
    expect(Array.from(new Uint8Array(await binRes.arrayBuffer()))).toEqual(Array.from(binaryBytes));

    const textRes = await tauriFetch('https://example.com/txt');
    expect(await textRes.text()).toBe('ok-text');
  });

  it('createTauriAiTransport.stream aborts native stream when consumer exits early', async () => {
    const abortedIds: string[] = [];
    let emitChunk!: (chunk: RustStreamChunk) => void;

    const bridge = createTauriBridge({
      createChannel: (onMessage) => {
        emitChunk = onMessage;
        return {};
      },
      invokeImpl: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
        if (cmd === 'http_stream_start') {
          const req = args?.req as { streamId: string };
          queueMicrotask(() => {
            emitChunk({ type: 'meta', streamId: req.streamId, status: 200, ok: true, headers: {} });
            emitChunk({ type: 'data', streamId: req.streamId, chunk: 'data: first\n\n' });
          });
          return { streamId: req.streamId } as T;
        }
        if (cmd === 'http_stream_abort') {
          abortedIds.push(String(args?.streamId));
          return true as T;
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      }
    });

    const transport = createTauriAiTransport(bridge);
    const streamRes = await transport.stream({
      url: 'https://api.example.com/v1/chat/completions',
      method: 'POST',
      body: '{}'
    });

    const collected: string[] = [];
    for await (const chunk of streamRes.stream()) {
      collected.push(chunk);
      break;
    }

    expect(collected).toEqual(['data: first\n\n']);
    expect(abortedIds.length).toBe(1);
    expect(abortedIds[0]).toMatch(/^desktop-stream-/);
  });

  it('createTauriAiTransport.stream handles abort before meta without unhandled rejection', async () => {
    const controller = new AbortController();
    const invokeImpl = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      if (cmd === 'http_stream_start') {
        const req = args?.req as { streamId: string };
        return { streamId: req.streamId } as T;
      }
      if (cmd === 'http_stream_abort') {
        return true as T;
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    };

    const bridge = createTauriBridge({
      createChannel: () => ({}),
      invokeImpl
    });

    const transport = createTauriAiTransport(bridge);
    const streamPromise = transport.stream({
      url: 'https://api.example.com/v1/chat/completions',
      method: 'POST',
      body: '{}',
      signal: controller.signal
    });

    controller.abort();
    await expect(streamPromise).rejects.toThrow();
  });

  it('routes writeTextFile and readTextFile to desktop Tauri commands', async () => {
    const files = new Map<string, string>();
    const bridge = createTauriBridge({
      invokeImpl: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
        if (cmd === 'desktop_write_text_file') {
          files.set(String(args?.path), String(args?.content));
          return undefined as T;
        }
        if (cmd === 'desktop_read_text_file') {
          return (files.get(String(args?.path)) ?? '') as T;
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      }
    });

    await bridge.writeTextFile('/tmp/report.html', '<h1>易道卷宗</h1>');
    expect(await bridge.readTextFile('/tmp/report.html')).toBe('<h1>易道卷宗</h1>');
  });
});
