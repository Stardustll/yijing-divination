// @vitest-environment node
import type { HttpOptions, HttpResponse as CapHttpResponse } from '@capacitor/core';
import { describe, expect, it } from 'vitest';
import { exportMobileArchiveFile, exportMobileTextFile } from '../src/native/fileBridge.js';
import {
  createMobileFetch,
  createMobileHttpTransport,
  type StreamingHttpPluginEvents,
  type StreamingHttpPluginLike
} from '../src/native/nativeHttp.js';
import { createMobileSecureVault, type NativeKeystorePlugin, type PreferencesPluginLike } from '../src/native/secureVault.js';

describe('Mobile native helpers hardening', () => {
  it('createMobileFetch base64-encodes binary bodies and forwards connectTimeout/readTimeout', async () => {
    const captured: HttpOptions[] = [];
    const capHttp = {
      async request(options: HttpOptions): Promise<CapHttpResponse> {
        captured.push(options);
        return { status: 200, headers: {}, data: 'ok', url: options.url };
      }
    };

    const mobileFetch = createMobileFetch({ native: true, capacitorHttp: capHttp });
    const binary = new Uint8Array([0x00, 0x7f, 0x80, 0xff]);
    const init = {
      method: 'PUT',
      body: binary,
      timeoutMs: 12345
    } as RequestInit & { timeoutMs: number };

    await mobileFetch('https://dav.example.com/blob.bin', init);
    expect(captured.length).toBe(1);
    expect(captured[0]?.data).toBe(Buffer.from(binary).toString('base64'));
    expect(captured[0]?.connectTimeout).toBe(12345);
    expect(captured[0]?.readTimeout).toBe(12345);
  });

  it('createMobileHttpTransport.stream forwards connectTimeout/readTimeout to CapacitorHttp', async () => {
    const captured: HttpOptions[] = [];
    const capHttp = {
      async request(options: HttpOptions): Promise<CapHttpResponse> {
        captured.push(options);
        return { status: 200, headers: { 'content-type': 'text/event-stream' }, data: 'data: hi\n\n', url: options.url };
      }
    };

    const transport = createMobileHttpTransport({ native: true, capacitorHttp: capHttp });
    const res = await transport.stream({
      url: 'https://api.example.com/v1/chat/completions',
      method: 'POST',
      body: '{"stream":true}',
      timeoutMs: 45000
    });

    expect(await res.text()).toBe('data: hi\n\n');
    expect(captured[0]?.connectTimeout).toBe(45000);
    expect(captured[0]?.readTimeout).toBe(45000);
  });

  it('createMobileSecureVault resets legacyMigration after a transient failure so later calls retry', async () => {
    let failFirst = true;
    const keystoreData = new Map<string, string>();
    const prefsData = new Map<string, string>([['yijing.vault.token', 'legacy-secret']]);

    const keystore: NativeKeystorePlugin = {
      async get({ key }) {
        return { value: keystoreData.get(key) ?? null };
      },
      async set({ key, value }) {
        keystoreData.set(key, value);
      },
      async remove({ key }) {
        keystoreData.delete(key);
      },
      async keys() {
        return { value: [...keystoreData.keys()] };
      }
    };

    const prefs: PreferencesPluginLike = {
      async get({ key }) {
        return { value: prefsData.get(key) ?? null };
      },
      async set({ key, value }) {
        prefsData.set(key, value);
      },
      async remove({ key }) {
        prefsData.delete(key);
      },
      async keys() {
        if (failFirst) {
          failFirst = false;
          throw new Error('transient prefs failure');
        }
        return { keys: [...prefsData.keys()] };
      }
    };

    const vault = createMobileSecureVault({ keystorePlugin: keystore, preferencesPlugin: prefs });
    await expect(vault.get('token')).rejects.toThrow('transient prefs failure');
    expect(await vault.get('token')).toBe('legacy-secret');
    expect(prefsData.has('yijing.vault.token')).toBe(false);
  });

  it('exportMobileTextFile writes and shares HTML reports natively and backs exportMobileArchiveFile', async () => {
    const written: Array<{ path: string; data: string }> = [];
    const shared: Array<{ title?: string; url?: string }> = [];

    const options = {
      native: true,
      filesystem: {
        async writeFile(opts: { path: string; data: string }) {
          written.push({ path: opts.path, data: opts.data });
          return { uri: `file:///cache/${opts.path}` };
        },
        async readFile() {
          return { data: '' };
        }
      },
      share: {
        async share(opts: { title?: string; url?: string }) {
          shared.push({ title: opts.title, url: opts.url });
          return {};
        }
      }
    };

    const htmlRes = await exportMobileTextFile(
      'report.html',
      '<html>乾为天</html>',
      'text/html;charset=utf-8',
      options
    );
    expect(htmlRes).toEqual({ path: 'file:///cache/report.html', shared: true });

    const archiveRes = await exportMobileArchiveFile('backup.yijing', '{"version":2}', options);
    expect(archiveRes).toEqual({
      mode: 'native-share',
      filename: 'backup.yijing',
      uri: 'file:///cache/backup.yijing'
    });
    expect(written.map((w) => w.path)).toEqual(['report.html', 'backup.yijing']);
    expect(shared.map((s) => s.url)).toEqual([
      'file:///cache/report.html',
      'file:///cache/backup.yijing'
    ]);
  });

  it('createMobileHttpTransport streams chunks incrementally before streamEnd and cleans up on early break', async () => {
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const removed: string[] = [];
    const abortedIds: string[] = [];
    let currentStreamId = '';

    const emit = <K extends keyof StreamingHttpPluginEvents>(
      eventName: K,
      payload: StreamingHttpPluginEvents[K]
    ) => {
      for (const cb of listeners.get(eventName) ?? []) {
        cb(payload);
      }
    };

    const streamingPlugin: StreamingHttpPluginLike = {
      async startStream(opts) {
        currentStreamId = opts.streamId ?? 's1';
        queueMicrotask(() => {
          emit('streamMeta', {
            streamId: currentStreamId,
            status: 200,
            headers: { 'content-type': 'text/event-stream' }
          });
          emit('streamChunk', { streamId: currentStreamId, data: 'data: chunk-1\n\n' });
        });
        return { streamId: currentStreamId };
      },
      async abortStream(opts) {
        abortedIds.push(opts.streamId);
        return { aborted: true };
      },
      async addListener(eventName, listenerFunc) {
        const list = listeners.get(eventName) ?? [];
        list.push(listenerFunc as (event: unknown) => void);
        listeners.set(eventName, list);
        return {
          async remove() {
            removed.push(eventName);
          }
        };
      }
    };

    const transport = createMobileHttpTransport({ native: true, streamingPlugin });
    const res = await transport.stream({
      url: 'https://api.example.com/v1/chat/completions',
      method: 'POST',
      body: '{"stream":true}'
    });

    const iter = res.stream()[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first).toEqual({ value: 'data: chunk-1\n\n', done: false });

    // Chunk 2 arrives ONLY AFTER chunk 1 was already consumed!
    emit('streamChunk', { streamId: currentStreamId, data: 'data: chunk-2\n\n' });
    const second = await iter.next();
    expect(second).toEqual({ value: 'data: chunk-2\n\n', done: false });

    // Early break/return must abort the native stream and remove all 4 listeners.
    await iter.return?.();
    expect(abortedIds).toEqual([currentStreamId]);
    expect(removed.sort()).toEqual(['streamChunk', 'streamEnd', 'streamError', 'streamMeta']);
  });

  it('createMobileHttpTransport triggers abortStream when AbortSignal fires mid-stream', async () => {
    const controller = new AbortController();
    const abortedIds: string[] = [];
    const removed: string[] = [];
    let currentStreamId = '';
    const listeners = new Map<string, Array<(event: unknown) => void>>();

    const streamingPlugin: StreamingHttpPluginLike = {
      async startStream(opts) {
        currentStreamId = opts.streamId ?? 's2';
        queueMicrotask(() => {
          for (const cb of listeners.get('streamMeta') ?? []) {
            cb({ streamId: currentStreamId, status: 200, headers: {} });
          }
        });
        return { streamId: currentStreamId };
      },
      async abortStream(opts) {
        abortedIds.push(opts.streamId);
        return { aborted: true };
      },
      async addListener(eventName, listenerFunc) {
        const list = listeners.get(eventName) ?? [];
        list.push(listenerFunc as (event: unknown) => void);
        listeners.set(eventName, list);
        return {
          async remove() {
            removed.push(eventName);
          }
        };
      }
    };

    const transport = createMobileHttpTransport({ native: true, streamingPlugin });
    const res = await transport.stream({
      url: 'https://api.example.com/v1/chat/completions',
      method: 'POST',
      body: '{"stream":true}',
      signal: controller.signal
    });

    const iter = res.stream()[Symbol.asyncIterator]();
    const pendingNext = iter.next();
    controller.abort();

    await expect(pendingNext).rejects.toThrow();
    expect(abortedIds).toEqual([currentStreamId]);
    expect(removed.sort()).toEqual(['streamChunk', 'streamEnd', 'streamError', 'streamMeta']);
  });
});
