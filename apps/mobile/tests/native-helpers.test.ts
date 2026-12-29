// @vitest-environment node
import type { HttpOptions, HttpResponse as CapHttpResponse } from '@capacitor/core';
import { describe, expect, it } from 'vitest';
import { createMobileFetch, createMobileHttpTransport } from '../src/native/nativeHttp.js';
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
});
