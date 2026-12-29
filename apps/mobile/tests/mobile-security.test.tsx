import { DatabaseSync } from 'node:sqlite';
import type { AiSseEvent, CategoryId, SyncAiConfigPayload } from '@yijing/contracts';
import { divine } from '@yijing/core';
import type { LocalRepository, SqlExecutor, SqlParam } from '@yijing/sync';
import { describe, expect, it, vi } from 'vitest';
import { createMobileHost } from '../src/host/mobileHost';
import {
  createMobileSecureVault,
  type NativeKeystorePlugin
} from '../src/native/secureVault';
import {
  CapacitorSqlExecutor,
  createMobileRepository,
  type CapacitorSqliteConnectionLike,
  type CapacitorSqliteHandle
} from '../src/native/sqliteExecutor';

/**
 * Create a real Node 22 `node:sqlite` in-memory `SqlExecutor` for integration tests.
 */
function createNodeSqliteExecutor(): SqlExecutor & { close(): void } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  let txDepth = 0;

  return {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      const stmt = db.prepare(sql);
      return stmt.all(...params) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      if (params.length === 0 && /^\s*(?:CREATE|PRAGMA|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) {
        db.exec(sql);
        return { changes: 0 };
      }
      const stmt = db.prepare(sql);
      const res = stmt.run(...params);
      return {
        changes: Number(res.changes ?? 0),
        lastInsertRowid: res.lastInsertRowid
      };
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      const outer = txDepth === 0;
      txDepth += 1;
      if (outer) db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        if (outer) db.exec('COMMIT');
        return result;
      } catch (err) {
        if (outer) db.exec('ROLLBACK');
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
    close() {
      db.close();
    }
  };
}

/**
 * Build a JSON fetch Response for mobile host API tests.
 */
function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

/**
 * Create a mock Capacitor SQLite handle with recorded SQL calls.
 */
function createMockSqliteHandle(): CapacitorSqliteHandle {
  return {
    open: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    query: vi.fn(async () => ({ values: [] })),
    run: vi.fn(async () => ({ changes: { changes: 0 } })),
    execute: vi.fn(async () => ({ changes: { changes: 0 } }))
  };
}

/**
 * Wrap a real SQLite repository with an upsertAiConfig spy to assert what reach SQLite.
 */
function createSpySqlRepository(sqlExecutor: SqlExecutor): {
  repository: LocalRepository;
  upsertCalls: SyncAiConfigPayload[];
} {
  const base = createMobileRepository({ sqlExecutor }).repository;
  const upsertCalls: SyncAiConfigPayload[] = [];
  const repository = new Proxy(base, {
    get(target, prop) {
      if (prop === 'upsertAiConfig') {
        return async (
          config: SyncAiConfigPayload,
          options?: Parameters<LocalRepository['upsertAiConfig']>[1]
        ) => {
          upsertCalls.push(config);
          return target.upsertAiConfig(config, options);
        };
      }
      if (prop === 'transaction') {
        return async <T,>(fn: (txRepo: LocalRepository) => Promise<T>): Promise<T> =>
          target.transaction(async () => fn(repository));
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
  return { repository, upsertCalls };
}

/**
 * Record request headers for mobile fetch integration tests.
 */
interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
}

/**
 * Convert HeadersInit into a lowercase header record for assertions.
 */
function headerRecord(input: HeadersInit | undefined): Record<string, string> {
  const headers = new Headers(input);
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

describe('@yijing/mobile security fixes (P1-36/37/38/39, P1-29, P0-01)', () => {
  it('secureVault 传播 Keystore 读写删除错误，并保持 yijing.vault. 命名空间与 keys 前缀过滤', async () => {
    const plugin: NativeKeystorePlugin = {
      get: vi.fn(async () => {
        throw new Error('keystore-locked');
      }),
      set: vi.fn(async () => undefined),
      remove: vi.fn(async () => {
        throw new Error('remove-failed');
      }),
      keys: vi.fn(async () => ({ value: ['yijing.vault.a', 'other.prefix'] }))
    };
    const vault = createMobileSecureVault({ keystorePlugin: plugin });

    await expect(vault.get('auth.token')).rejects.toThrow('keystore-locked');
    expect(plugin.get).toHaveBeenCalledWith({ key: 'yijing.vault.auth.token' });

    await expect(vault.remove('auth.token')).rejects.toThrow('remove-failed');
    expect(plugin.remove).toHaveBeenCalledWith({ key: 'yijing.vault.auth.token' });

    expect(await vault.keys()).toEqual(['a']);

    const store = new Map<string, string>();
    const workingPlugin: NativeKeystorePlugin = {
      async get({ key }) {
        return { value: store.get(key) ?? null };
      },
      async set({ key, value }) {
        store.set(key, value);
      },
      async remove({ key }) {
        store.delete(key);
      },
      async keys() {
        return { value: [...store.keys()] };
      }
    };
    const workingVault = createMobileSecureVault({ keystorePlugin: workingPlugin });
    await workingVault.set('b', 'value-b');
    await workingVault.set('c', 'value-c');
    await workingVault.remove('b');
    expect(await workingVault.get('b')).toBeNull();
    expect(await workingVault.keys()).toEqual(['c']);
  });

  it('个人 AI Key 只写安全存储，SQLite api_key 为空且读取不回退明文', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const host = createMobileHost({ sqlExecutor, vault, nativeHttp: false });

    const saved = await host.storage.upsertAiConfig({
      name: 'Vault Only AI',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-vault-only-1234',
      model: 'deepseek-chat',
      isActive: true
    });
    expect(saved.hasApiKey).toBe(true);
    expect(await vault.get('ai.apiKey.Vault Only AI')).toBe('sk-vault-only-1234');

    const rows = await sqlExecutor.query<{ api_key: string | null; has_api_key: number }>(
      'SELECT api_key, has_api_key FROM sync_ai_configs WHERE name = ?',
      ['Vault Only AI']
    );
    expect(rows[0].api_key).toBeNull();
    expect(rows[0].has_api_key).toBe(1);

    const archive = await host.syncBridge.exportArchive({ scope: 'full', includeAiKeys: true });
    expect(archive.format).toBe('yijing-archive');
    if (archive.format === 'yijing-archive') {
      const exportedConfig = archive.data.aiConfigs.find((item) => item.name === 'Vault Only AI');
      expect(exportedConfig?.apiKey).toBe('sk-vault-only-1234');
    }

    await vault.remove('ai.apiKey.Vault Only AI');
    const listed = await host.storage.listAiConfigs();
    const entry = listed.find((item) => item.name === 'Vault Only AI');
    expect(entry?.hasApiKey).toBe(false);
    expect(entry?.apiKey ?? '').not.toContain('sk-vault-only-1234');

    sqlExecutor.close();
  });

  it('存量 SQLite 明文 api_key 一次性迁移到 vault 并清空列', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const firstHost = createMobileHost({
      sqlExecutor,
      vault: createMobileSecureVault({ useMemoryOnly: true }),
      nativeHttp: false
    });
    await firstHost.storage.listAiConfigs();

    const ts = new Date().toISOString();
    sqlExecutor.execute(
      `INSERT INTO sync_ai_configs (
        owner_id, name, provider, base_url, api_key, has_api_key, model,
        context_window, reasoning_effort, is_active, created_at, updated_at, deleted_at, sync_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'local',
        'Legacy Plain AI',
        'deepseek',
        'https://api.deepseek.com/v1',
        'sk-legacy-plain-999',
        1,
        'deepseek-chat',
        131072,
        'auto',
        1,
        ts,
        ts,
        null,
        null
      ]
    );

    const secondVault = createMobileSecureVault({ useMemoryOnly: true });
    const secondHost = createMobileHost({
      sqlExecutor,
      vault: secondVault,
      nativeHttp: false
    });
    const listed = await secondHost.storage.listAiConfigs();
    expect(await secondVault.get('ai.apiKey.Legacy Plain AI')).toBe('sk-legacy-plain-999');
    expect(listed.find((item) => item.name === 'Legacy Plain AI')?.hasApiKey).toBe(true);

    const rows = await sqlExecutor.query<{ api_key: string | null; has_api_key: number }>(
      'SELECT api_key, has_api_key FROM sync_ai_configs WHERE name = ?',
      ['Legacy Plain AI']
    );
    expect(rows[0].api_key).toBeNull();
    expect(rows[0].has_api_key).toBe(1);

    sqlExecutor.close();
  });

  it('CapacitorSqlExecutor 默认启用加密连接并调用 setEncryptionSecret/口令校验及旧明文库迁移', async () => {
    const handle = createMockSqliteHandle();
    const createConnection = vi.fn(
      async (
        _database: string,
        _encrypted: boolean,
        _mode: string,
        _version: number,
        _readonly: boolean
      ) => handle
    );
    const setEncryptionSecret = vi.fn(async () => undefined);
    const checkEncryptionSecret = vi.fn(async () => ({ result: true }));
    const isSecretStored = vi.fn(async () => ({ result: false }));
    const isDatabaseEncrypted = vi.fn(async () => {
      throw new Error('Database does not exist');
    });
    const connection: CapacitorSqliteConnectionLike = {
      checkConnectionsConsistency: vi.fn(async () => ({ result: true })),
      isConnection: vi.fn(async () => ({ result: false })),
      retrieveConnection: vi.fn(async () => handle),
      createConnection,
      closeConnection: vi.fn(async () => undefined),
      isSecretStored,
      setEncryptionSecret,
      checkEncryptionSecret,
      isDatabaseEncrypted
    };

    const executor = new CapacitorSqlExecutor({
      sqliteConnection: connection,
      encryptionSecret: async () => 'vault-derived-db-secret'
    });
    await executor.query('SELECT 1');
    expect(setEncryptionSecret).toHaveBeenCalledWith('vault-derived-db-secret');
    expect(createConnection).toHaveBeenCalledWith('yijing_v2', true, 'secret', 1, false);

    const legacyHandle = createMockSqliteHandle();
    const legacyCreateConnection = vi.fn(
      async (
        _database: string,
        _encrypted: boolean,
        _mode: string,
        _version: number,
        _readonly: boolean
      ) => legacyHandle
    );
    const legacyConnection: CapacitorSqliteConnectionLike = {
      checkConnectionsConsistency: vi.fn(async () => ({ result: true })),
      isConnection: vi.fn(async () => ({ result: false })),
      retrieveConnection: vi.fn(async () => legacyHandle),
      createConnection: legacyCreateConnection,
      closeConnection: vi.fn(async () => undefined),
      isSecretStored: vi.fn(async () => ({ result: true })),
      setEncryptionSecret: vi.fn(async () => undefined),
      checkEncryptionSecret: vi.fn(async () => ({ result: true })),
      isDatabaseEncrypted: vi.fn(async () => ({ result: false }))
    };
    const legacyExecutor = new CapacitorSqlExecutor({
      sqliteConnection: legacyConnection,
      encryptionSecret: 'existing-secret'
    });
    await legacyExecutor.query('SELECT 1');
    expect(legacyCreateConnection).toHaveBeenCalledWith('yijing_v2', true, 'encryption', 1, false);

    const mismatchHandle = createMockSqliteHandle();
    const mismatchConnection: CapacitorSqliteConnectionLike = {
      checkConnectionsConsistency: vi.fn(async () => ({ result: true })),
      isConnection: vi.fn(async () => ({ result: false })),
      retrieveConnection: vi.fn(async () => mismatchHandle),
      createConnection: vi.fn(async () => mismatchHandle),
      closeConnection: vi.fn(async () => undefined),
      isSecretStored: vi.fn(async () => ({ result: true })),
      setEncryptionSecret: vi.fn(async () => undefined),
      checkEncryptionSecret: vi.fn(async () => ({ result: false })),
      isDatabaseEncrypted: vi.fn(async () => ({ result: true }))
    };
    const mismatchExecutor = new CapacitorSqlExecutor({
      sqliteConnection: mismatchConnection,
      encryptionSecret: 'wrong-secret'
    });
    await expect(mismatchExecutor.query('SELECT 1')).rejects.toThrow(/口令不一致/);
  });

  it('setServerUrl 切换非空服务器会清 token/访问码并重置 cursor，清空 URL 同样重置 cursor', async () => {
    const requests: RecordedRequest[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({ url, method, headers: headerRecord(init?.headers) });
      if (url.endsWith('/api/v1/auth/login')) {
        return jsonResponse({ ok: true, token: 'TOK_A_SECRET' });
      }
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse({
          ok: true,
          user: {
            id: 'u-a',
            username: 'alice',
            email: 'alice@example.com',
            displayName: 'Alice',
            role: 'user',
            status: 'active',
            bio: '',
            avatarUrl: 'preset:taiji',
            invitedBy: null,
            inviterName: null,
            inviteCode: null,
            registerNote: '',
            reviewedBy: null,
            reviewerName: null,
            reviewedAt: null,
            reviewNote: '',
            lastLoginAt: new Date().toISOString(),
            loginCount: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          },
          accessPass: null,
          policy: {
            registrationMode: 'open',
            allowUserInvite: true,
            userInviteQuota: 5,
            userInviteAutoApprove: true,
            requireEmailOnRegister: false,
            requireReasonOnApproval: false,
            requireLoginToAccess: false,
            allowAccessCode: true,
            accessCodeSessionHours: 24
          }
        });
      }
      if (url.endsWith('/api/v1/system/announcements')) {
        return jsonResponse({ ok: true, items: [] });
      }
      if (url.endsWith('/api/v1/auth/sessions')) {
        return jsonResponse({ ok: true, items: [] });
      }
      return jsonResponse({ error: `Unexpected ${method} ${url}` }, 404);
    });

    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const host = createMobileHost({
      sqlExecutor,
      vault,
      nativeHttp: false,
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      initialServerUrl: 'https://server-a.example'
    });

    await host.apiClient.login({ account: 'alice', password: 'pw' });
    expect(await vault.get('auth.bearerToken')).toBe('TOK_A_SECRET');
    await vault.set('auth.accessPassToken', 'PASS_A');

    await host.repository.updateSyncState({ cursor: 42 });
    await host.syncBridge.setServerUrl('https://server-b.example');
    expect(await vault.get('auth.bearerToken')).toBeNull();
    expect(await vault.get('auth.accessPassToken')).toBeNull();
    expect((await host.repository.getSyncState()).cursor).toBe(0);

    await host.apiClient.listSessions();
    const sessionRequest = requests.filter((item) => item.url.endsWith('/auth/sessions')).pop();
    expect(sessionRequest?.url).toBe('https://server-b.example/api/v1/auth/sessions');
    expect(sessionRequest?.headers.authorization).toBeUndefined();
    expect(sessionRequest?.headers['x-access-pass']).toBeUndefined();

    await host.repository.updateSyncState({ cursor: 17 });
    await host.syncBridge.setServerUrl(null);
    expect((await host.repository.getSyncState()).cursor).toBe(0);
    expect(await vault.get('auth.bearerToken')).toBeNull();
    sqlExecutor.close();
  });

  it('saveCloudTarget 目标变化或清空时重置 cloudWatermarks，目标未变时不重置', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const host = createMobileHost({
      sqlExecutor,
      vault: createMobileSecureVault({ useMemoryOnly: true }),
      nativeHttp: false
    });
    await host.syncBridge.getStatus();
    await host.repository.updateSyncState({ cloudWatermarks: { deviceA: 15 } });

    const targetA = {
      provider: 'webdav' as const,
      endpointUrl: 'https://dav-a.example.com',
      basePath: '/yijing-sync',
      username: 'alice',
      password: 'app-password'
    };
    await host.syncBridge.saveCloudTarget(targetA, 'passphrase-strong-123');
    expect((await host.repository.getSyncState()).cloudWatermarks).toEqual({});

    await host.repository.updateSyncState({ cloudWatermarks: { deviceA: 9 } });
    await host.syncBridge.saveCloudTarget(targetA, 'passphrase-strong-123');
    expect((await host.repository.getSyncState()).cloudWatermarks).toEqual({ deviceA: 9 });

    await host.syncBridge.saveCloudTarget(
      {
        ...targetA,
        endpointUrl: 'https://dav-b.example.com'
      },
      'passphrase-strong-123'
    );
    expect((await host.repository.getSyncState()).cloudWatermarks).toEqual({});

    await host.repository.updateSyncState({ cloudWatermarks: { deviceB: 3 } });
    await host.syncBridge.saveCloudTarget(null);
    expect((await host.repository.getSyncState()).cloudWatermarks).toEqual({});
    sqlExecutor.close();
  });

  it('redeemAccessCode 成功后清除 Bearer 并改用 X-Access-Pass 请求头', async () => {
    const requests: RecordedRequest[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = headerRecord(init?.headers);
      requests.push({ url, method, headers });
      if (url.endsWith('/api/v1/auth/login')) {
        return jsonResponse({ ok: true, token: 'TOK_USER_SECRET' });
      }
      if (url.endsWith('/api/v1/system/announcements')) {
        return jsonResponse({ ok: true, items: [] });
      }
      if (url.endsWith('/api/v1/auth/access-code/verify')) {
        return jsonResponse({ ok: true, passToken: 'PASS_XYZ' });
      }
      if (url.endsWith('/api/v1/auth/sessions')) {
        return jsonResponse({ ok: true, items: [] });
      }
      if (url.endsWith('/api/v1/auth/me')) {
        if (headers.authorization === 'Bearer TOK_USER_SECRET') {
          return jsonResponse({
            ok: true,
            user: {
              id: 'u-user',
              username: 'bob',
              email: 'bob@example.com',
              displayName: 'Bob',
              role: 'user',
              status: 'active',
              bio: '',
              avatarUrl: 'preset:taiji',
              invitedBy: null,
              inviterName: null,
              inviteCode: null,
              registerNote: '',
              reviewedBy: null,
              reviewerName: null,
              reviewedAt: null,
              reviewNote: '',
              lastLoginAt: new Date().toISOString(),
              loginCount: 1,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            },
            accessPass: null,
            policy: {
              registrationMode: 'open',
              allowUserInvite: true,
              userInviteQuota: 5,
              userInviteAutoApprove: true,
              requireEmailOnRegister: false,
              requireReasonOnApproval: false,
              requireLoginToAccess: false,
              allowAccessCode: true,
              accessCodeSessionHours: 24
            }
          });
        }
        expect(headers['x-access-pass']).toBe('PASS_XYZ');
        expect(headers.authorization).toBeUndefined();
        return jsonResponse({
          ok: true,
          user: null,
          accessPass: {
            id: 'guest-session-1',
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            accessCodeId: 1,
            label: '访客'
          },
          policy: {
            registrationMode: 'open',
            allowUserInvite: true,
            userInviteQuota: 5,
            userInviteAutoApprove: true,
            requireEmailOnRegister: false,
            requireReasonOnApproval: false,
            requireLoginToAccess: false,
            allowAccessCode: true,
            accessCodeSessionHours: 24
          }
        });
      }
      return jsonResponse({ error: `Unexpected ${method} ${url}` }, 404);
    });

    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const host = createMobileHost({
      sqlExecutor,
      vault,
      nativeHttp: false,
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      initialServerUrl: 'https://server.example'
    });

    await host.apiClient.login({ account: 'bob', password: 'pw' });
    expect(await vault.get('auth.bearerToken')).toBe('TOK_USER_SECRET');

    await host.apiClient.redeemAccessCode({ code: 'GUEST-CODE' });
    expect(await vault.get('auth.bearerToken')).toBeNull();
    expect(await vault.get('auth.accessPassToken')).toBe('PASS_XYZ');

    const authMeAfterRedeem = requests.filter((item) => item.url.endsWith('/auth/me')).pop();
    expect(authMeAfterRedeem?.headers['x-access-pass']).toBe('PASS_XYZ');
    expect(authMeAfterRedeem?.headers.authorization).toBeUndefined();

    await host.apiClient.listSessions();
    const sessionRequest = requests.filter((item) => item.url.endsWith('/auth/sessions')).pop();
    expect(sessionRequest?.headers['x-access-pass']).toBe('PASS_XYZ');
    expect(sessionRequest?.headers.authorization).toBeUndefined();
    sqlExecutor.close();
  });

  it('归档导入携带 apiKey 时 repo 永不明文落 Key，vault 接收 Key 且导出可恢复', async () => {
    const sourceSql = createNodeSqliteExecutor();
    const sourceHost = createMobileHost({
      sqlExecutor: sourceSql,
      vault: createMobileSecureVault({ useMemoryOnly: true }),
      nativeHttp: false
    });
    await sourceHost.storage.upsertAiConfig({
      name: 'Imported AI',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-imported-key-abc',
      model: 'deepseek-chat',
      isActive: true
    });
    const sourceArchive = await sourceHost.syncBridge.exportArchive({
      scope: 'full',
      includeAiKeys: true
    });
    expect(sourceArchive.format).toBe('yijing-archive');
    sourceSql.close();

    const targetSql = createNodeSqliteExecutor();
    const targetVault = createMobileSecureVault({ useMemoryOnly: true });
    const spy = createSpySqlRepository(targetSql);
    const targetHost = createMobileHost({
      repository: spy.repository,
      vault: targetVault,
      nativeHttp: false
    });

    await targetHost.syncBridge.importArchive(sourceArchive);

    const importedCalls = spy.upsertCalls.filter((cfg) => cfg.name === 'Imported AI');
    expect(importedCalls.length).toBeGreaterThan(0);
    for (const call of importedCalls) {
      expect('apiKey' in call).toBe(false);
      expect(call.hasApiKey).toBe(true);
    }
    expect(await targetVault.get('ai.apiKey.Imported AI')).toBe('sk-imported-key-abc');
    const rows = await targetSql.query<{ api_key: string | null }>(
      'SELECT api_key FROM sync_ai_configs WHERE owner_id = ? AND name = ?',
      ['local', 'Imported AI']
    );
    expect(rows[0]?.api_key).toBeNull();

    const proxied = await targetHost.repository.getAiConfig('Imported AI');
    expect(proxied?.apiKey).toBe('sk-imported-key-abc');
    const exported = await targetHost.syncBridge.exportArchive({
      scope: 'full',
      includeAiKeys: true
    });
    if (exported.format === 'yijing-archive') {
      expect(exported.data.aiConfigs.find((cfg) => cfg.name === 'Imported AI')?.apiKey).toBe(
        'sk-imported-key-abc'
      );
    } else {
      throw new Error('expected plain archive');
    }
    targetSql.close();
  });

  it('服务端同步下发含 apiKey 的 AI 配置时不写入 SQLite 明文，vault 接收并可供导出', async () => {
    const ts = new Date().toISOString();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/v1/sync/preflight')) {
        return jsonResponse({
          ok: true,
          protocolVersion: 3,
          serverCursor: 1,
          serverTime: ts,
          toPushCount: 0,
          toPullCount: 1,
          conflicts: [],
          cloudKeys: []
        });
      }
      if (url.endsWith('/api/v1/sync/push-pull')) {
        return jsonResponse({
          ok: true,
          protocolVersion: 3,
          nextCursor: 2,
          serverTime: ts,
          changes: {
            readings: [],
            verifications: [],
            interpretations: [],
            strategies: [],
            aiConfigs: [
              {
                name: 'Synced AI',
                provider: 'deepseek',
                baseUrl: 'https://api.deepseek.com/v1',
                apiKey: 'sk-sync-pulled-777',
                hasApiKey: true,
                model: 'deepseek-chat',
                contextWindow: 131072,
                reasoningEffort: 'auto',
                isActive: true,
                createdAt: ts,
                updatedAt: ts,
                deletedAt: null
              }
            ]
          },
          tombstones: [],
          report: {
            pushed: 0,
            pulled: 1,
            merged: 1,
            conflictCount: 0,
            unchangedCount: 0,
            idempotent: false,
            byEntity: {
              readings: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              aiConfigs: { accepted: 1, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 1 }
            }
          },
          strategyDeployment: null
        });
      }
      return jsonResponse({ error: `Unexpected ${url}` }, 404);
    });

    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    await vault.set('auth.bearerToken', 'TOK_SYNC');
    const spy = createSpySqlRepository(sqlExecutor);
    const host = createMobileHost({
      repository: spy.repository,
      vault,
      nativeHttp: false,
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      initialServerUrl: 'https://sync.example'
    });

    await host.syncBridge.preflightServerSync();
    await host.syncBridge.runServerSync();

    const syncedCalls = spy.upsertCalls.filter((cfg) => cfg.name === 'Synced AI');
    expect(syncedCalls.length).toBeGreaterThan(0);
    for (const call of syncedCalls) {
      expect('apiKey' in call).toBe(false);
      expect(call.hasApiKey).toBe(true);
    }
    expect(await vault.get('ai.apiKey.Synced AI')).toBe('sk-sync-pulled-777');
    const rows = await sqlExecutor.query<{ api_key: string | null; has_api_key: number }>(
      'SELECT api_key, has_api_key FROM sync_ai_configs WHERE owner_id = ? AND name = ?',
      ['local', 'Synced AI']
    );
    expect(rows[0]?.api_key).toBeNull();
    expect(rows[0]?.has_api_key).toBe(1);
    expect((await host.repository.getAiConfig('Synced AI'))?.apiKey).toBe('sk-sync-pulled-777');
    const exported = await host.syncBridge.exportArchive({ scope: 'full', includeAiKeys: true });
    if (exported.format === 'yijing-archive') {
      expect(exported.data.aiConfigs.find((cfg) => cfg.name === 'Synced AI')?.apiKey).toBe(
        'sk-sync-pulled-777'
      );
    } else {
      throw new Error('expected plain archive');
    }
    sqlExecutor.close();
  });

  it('relatedCases 仅传同流派安全字段：跨派同占类案例与盘面摘要不进入提示词', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const capturedBodies: Array<Record<string, unknown>> = [];
    const encoder = new TextEncoder();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/chat/completions')) {
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        const sse =
          'data: {"choices":[{"delta":{"content":"同流派案例校验完成"}}]}\n\n' +
          'data: [DONE]\n\n';
        return new Response(
          new ReadableStream({
            start(controller) {
              const bytes = encoder.encode(sse);
              controller.enqueue(bytes.slice(0, 21));
              controller.enqueue(bytes.slice(21));
              controller.close();
            }
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }
      return jsonResponse({ error: `Unexpected ${url}` }, 404);
    });
    const host = createMobileHost({
      sqlExecutor,
      vault,
      nativeHttp: false,
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch
    });

    const currentChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'related-current-liuyao',
      question: '当前六爻盘'
    });
    await host.storage.saveReading(currentChart);

    const crossChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [7, 8],
      seed: 'related-cross-meihua',
      question: '跨流派梅花盘'
    });
    await host.storage.saveReading(crossChart);
    const crossRow = await host.repository.getReading(crossChart.chartId);
    await host.repository.upsertReading({
      ...crossRow!,
      categoryId: currentChart.category.id as CategoryId,
      ruleSummary: 'CROSS_SCHOOL_DIAG_SUMMARY'
    });
    await host.storage.upsertVerification(crossChart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '跨派案例',
      feedbackTags: ['跨派标签'],
      userNotes: '跨派备注'
    });

    const sameChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'related-same-liuyao',
      question: '同流派六爻盘'
    });
    await host.storage.saveReading(sameChart);
    const sameRow = await host.repository.getReading(sameChart.chartId);
    await host.repository.upsertReading({
      ...sameRow!,
      ruleSummary: 'SAME_SCHOOL_DIAG_SUMMARY'
    });
    await host.storage.upsertVerification(sameChart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '同派案例',
      feedbackTags: ['同派标签'],
      userNotes: '同派备注'
    });

    await host.storage.upsertAiConfig({
      name: '相关案例校验渠道',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-related-check-321',
      model: 'deepseek-chat',
      isActive: true
    });

    await host.apiClient.streamInterpret(
      { chartId: currentChart.chartId, stream: true, allowLocalFallback: false },
      () => undefined
    );
    expect(capturedBodies).toHaveLength(1);
    const messages = capturedBodies[0].messages as Array<{ role: string; content: string }>;
    const promptText = messages.map((item) => item.content).join('\n');
    expect(promptText).toContain(sameChart.chartId);
    expect(promptText).not.toContain(crossChart.chartId);
    expect(promptText).not.toContain('CROSS_SCHOOL_DIAG_SUMMARY');
    expect(promptText).not.toContain('SAME_SCHOOL_DIAG_SUMMARY');
    sqlExecutor.close();
  });

  it('未登录/无访问码时匿名 AI 调用不请求服务端并按 allowLocalFallback 本地回退或给出清晰错误', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('匿名状态不应请求服务端');
    });
    const sqlExecutor = createNodeSqliteExecutor();
    const host = createMobileHost({
      sqlExecutor,
      vault: createMobileSecureVault({ useMemoryOnly: true }),
      nativeHttp: false,
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      initialServerUrl: 'https://cloud-server.example'
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p0-01-anonymous',
      question: '匿名本地回退'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (event) => events.push(event)
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'done')).toBe(true);
    expect(events.filter((event) => event.type === 'delta').map((event) => event.text).join('')).not.toBe('');

    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        () => undefined
      )
    ).rejects.toThrow(/登录|访问码/);
    expect(fetchImpl).not.toHaveBeenCalled();

    const probe = await host.apiClient.testAiConnection({
      provider: 'local-rule',
      baseUrl: '',
      apiKey: '',
      model: 'classical-rule-engine'
    });
    expect(probe.ok).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
    sqlExecutor.close();
  });

  it('有凭据但服务端返回 401/ACCESS_REQUIRED 时按 allowLocalFallback 回退本地或抛清晰错误', async () => {
    const serverRequests: Record<string, string>[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      serverRequests.push(headerRecord(init?.headers));
      return jsonResponse({ error: '请先登录或兑换访问码', code: 'ACCESS_REQUIRED' }, 401);
    });
    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    await vault.set('auth.accessPassToken', 'PASS_SERVER');
    const host = createMobileHost({
      sqlExecutor,
      vault,
      nativeHttp: false,
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      initialServerUrl: 'https://cloud-server.example'
    });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'p0-01-401-fallback',
      question: '服务端 401 回退'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (event) => events.push(event)
    );
    expect(serverRequests).toHaveLength(1);
    expect(serverRequests[0]['x-access-pass']).toBe('PASS_SERVER');
    expect(events.some((event) => event.type === 'done')).toBe(true);
    expect(events.filter((event) => event.type === 'delta').map((event) => event.text).join('')).not.toBe('');

    await expect(
      host.apiClient.streamInterpret(
        { chartId: chart.chartId, stream: true, allowLocalFallback: false },
        () => undefined
      )
    ).rejects.toThrow(/ACCESS_REQUIRED/);
    expect(serverRequests).toHaveLength(2);
    expect(serverRequests[1]['x-access-pass']).toBe('PASS_SERVER');
    sqlExecutor.close();
  });
});
