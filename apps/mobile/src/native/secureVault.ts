import { Capacitor, registerPlugin } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';

/** Hook contract for native Android Keystore / iOS Keychain Capacitor secure storage plugins. */
export interface NativeKeystorePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  keys(): Promise<{ value: string[] }>;
}

/** Minimal Capacitor Preferences plugin subset used as fallback vault backend. */
export interface PreferencesPluginLike {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  keys(): Promise<{ keys: string[] }>;
}

/** Cross-platform mobile secret vault interface for tokens, API keys, and cloud sync credentials. */
export interface MobileSecureVault {
  readonly backend: 'keystore' | 'preferences' | 'memory';
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

/** Configuration options for `createMobileSecureVault`. */
export interface CreateMobileSecureVaultOptions {
  namespace?: string;
  keystorePlugin?: NativeKeystorePlugin | null;
  preferencesPlugin?: PreferencesPluginLike | null;
  useMemoryOnly?: boolean;
}

const DEFAULT_NAMESPACE = 'yijing.vault.';
const SecureStoragePlugin = registerPlugin<NativeKeystorePlugin>('SecureStoragePlugin');

/**
 * Create a mobile secret storage adapter backed by:
 * 1. Native Android Keystore AES-GCM / iOS Keychain (`SecureStoragePlugin` hook when available or injected);
 * 2. `@capacitor/preferences` (native SharedPreferences / NSUserDefaults or web localStorage);
 * 3. In-memory map when explicitly isolated in unit tests.
 *
 * Keystore-mode read/remove failures propagate to callers instead of being reported as
 * missing keys or successful deletions.
 *
 * @param options Optional namespace prefix and plugin overrides.
 * @returns Mobile secret vault instance.
 */
export function createMobileSecureVault(
  options: CreateMobileSecureVaultOptions = {}
): MobileSecureVault {
  const prefix = options.namespace ?? DEFAULT_NAMESPACE;
  const scopedKey = (key: string) => `${prefix}${key}`;

  if (options.useMemoryOnly) {
    const store = new Map<string, string>();
    return {
      backend: 'memory',
      async get(key) {
        return store.get(scopedKey(key)) ?? null;
      },
      async set(key, value) {
        store.set(scopedKey(key), value);
      },
      async remove(key) {
        store.delete(scopedKey(key));
      },
      async keys() {
        return [...store.keys()].map((k) => k.slice(prefix.length));
      },
      async clear() {
        store.clear();
      }
    };
  }

  const keystore: NativeKeystorePlugin | null =
    options.keystorePlugin !== undefined
      ? options.keystorePlugin
      : Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('SecureStoragePlugin')
        ? SecureStoragePlugin
        : null;
  const prefs: PreferencesPluginLike = options.preferencesPlugin ?? Preferences;

  if (keystore) {
    let legacyMigration: Promise<void> | null = null;
    const migrateLegacyPlaintext = (): Promise<void> => {
      if (!legacyMigration) {
        legacyMigration = (async () => {
          const legacy = await prefs.keys();
          for (const key of legacy.keys.filter((item) => item.startsWith(prefix))) {
            const current = await keystore.get({ key });
            if (!current.value) {
              const plain = await prefs.get({ key });
              if (plain.value !== null) {
                await keystore.set({ key, value: plain.value });
              }
            }
            await prefs.remove({ key });
          }
        })().catch((err) => {
          legacyMigration = null;
          throw err;
        });
      }
      return legacyMigration;
    };
    return {
      backend: 'keystore',
      async get(key) {
        await migrateLegacyPlaintext();
        const res = await keystore.get({ key: scopedKey(key) });
        return res.value ?? null;
      },
      async set(key, value) {
        await migrateLegacyPlaintext();
        await keystore.set({ key: scopedKey(key), value });
      },
      async remove(key) {
        await migrateLegacyPlaintext();
        await keystore.remove({ key: scopedKey(key) });
      },
      async keys() {
        await migrateLegacyPlaintext();
        const res = await keystore.keys();
        return res.value.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
      },
      async clear() {
        const all = await this.keys();
        for (const key of all) {
          await this.remove(key);
        }
      }
    };
  }

  return {
    backend: 'preferences',
    async get(key) {
      const res = await prefs.get({ key: scopedKey(key) });
      return res.value ?? null;
    },
    async set(key, value) {
      await prefs.set({ key: scopedKey(key), value });
    },
    async remove(key) {
      await prefs.remove({ key: scopedKey(key) });
    },
    async keys() {
      const res = await prefs.keys();
      return res.keys.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
    },
    async clear() {
      const all = await this.keys();
      for (const key of all) {
        await this.remove(key);
      }
    }
  };
}
