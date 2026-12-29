// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const keystoreStore = new Map<string, string>();
  const prefsStore = new Map<string, string>();
  return {
    keystoreStore,
    prefsStore,
    plugin: {
      get: vi.fn(async ({ key }: { key: string }) => ({
        value: keystoreStore.get(key) ?? null
      })),
      set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
        keystoreStore.set(key, value);
      }),
      remove: vi.fn(async ({ key }: { key: string }) => {
        keystoreStore.delete(key);
      }),
      keys: vi.fn(async () => ({ value: [...keystoreStore.keys()] }))
    },
    preferences: {
      get: vi.fn(async ({ key }: { key: string }) => ({
        value: prefsStore.get(key) ?? null
      })),
      set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
        prefsStore.set(key, value);
      }),
      remove: vi.fn(async ({ key }: { key: string }) => {
        prefsStore.delete(key);
      }),
      keys: vi.fn(async () => ({ keys: [...prefsStore.keys()] }))
    },
    isNativePlatform: vi.fn(() => true),
    isPluginAvailable: vi.fn((name: string) => name === 'SecureStoragePlugin')
  };
});

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: mocks.isNativePlatform,
    isPluginAvailable: mocks.isPluginAvailable
  },
  registerPlugin: () => mocks.plugin
}));

vi.mock('@capacitor/preferences', () => ({
  Preferences: mocks.preferences
}));

import { createMobileSecureVault } from '../src/native/secureVault';

beforeEach(() => {
  mocks.keystoreStore.clear();
  mocks.prefsStore.clear();
  vi.clearAllMocks();
  mocks.isNativePlatform.mockReturnValue(true);
  mocks.isPluginAvailable.mockImplementation((name: string) => name === 'SecureStoragePlugin');
});

describe('SecureStoragePlugin availability and legacy plaintext migration', () => {
  it('原生平台存在 SecureStoragePlugin 时默认启用 Keystore 后端并读写删除', async () => {
    const vault = createMobileSecureVault();
    expect(vault.backend).toBe('keystore');
    expect(mocks.isPluginAvailable).toHaveBeenCalledWith('SecureStoragePlugin');

    await vault.set('auth.bearerToken', 'TOKEN-KEYSTORE');
    expect(await vault.get('auth.bearerToken')).toBe('TOKEN-KEYSTORE');
    expect(mocks.keystoreStore.get('yijing.vault.auth.bearerToken')).toBe('TOKEN-KEYSTORE');
    expect(await vault.keys()).toEqual(['auth.bearerToken']);

    await vault.remove('auth.bearerToken');
    expect(await vault.get('auth.bearerToken')).toBeNull();
  });

  it('首次使用 Keystore 时将旧 Preferences 明文键迁入 Keystore 并删除明文', async () => {
    mocks.prefsStore.set('yijing.vault.ai.apiKey.Legacy', 'sk-legacy-pref');
    mocks.prefsStore.set('yijing.vault.auth.accessPassToken', 'PASS-LEGACY');
    mocks.prefsStore.set('unrelated.key', 'keep-me');

    const vault = createMobileSecureVault();
    expect(await vault.get('ai.apiKey.Legacy')).toBe('sk-legacy-pref');
    expect(await vault.get('auth.accessPassToken')).toBe('PASS-LEGACY');
    expect(mocks.keystoreStore.get('yijing.vault.ai.apiKey.Legacy')).toBe('sk-legacy-pref');
    expect(mocks.prefsStore.get('yijing.vault.ai.apiKey.Legacy')).toBeUndefined();
    expect(mocks.prefsStore.get('yijing.vault.auth.accessPassToken')).toBeUndefined();
    expect(mocks.prefsStore.get('unrelated.key')).toBe('keep-me');
    expect(mocks.preferences.remove).toHaveBeenCalledWith({ key: 'yijing.vault.ai.apiKey.Legacy' });
  });

  it('原生插件不可用时回退 Preferences', () => {
    mocks.isPluginAvailable.mockReturnValue(false);
    const vault = createMobileSecureVault();
    expect(vault.backend).toBe('preferences');
  });
});
