import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAppServer } from '../src/server.mjs';
import { syncWithAccountServer } from '../web/local-store.js';

process.env.YIJING_ADMIN_PASSWORD = randomUUID();

/**
 * 为浏览器同步客户端提供测试独占的 localStorage。
 *
 * @param {import('node:test').TestContext} t 测试上下文
 */
function installStorage(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value)
    }
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
}

test('同步契约：Bearer 鉴权、Key 开关透传与公网 HTTP 拒绝', async (t) => {
  installStorage(t);
  const server = createAppServer({ dbPath: ':memory:', runtimeMode: 'cloud-server' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const username = `sync_contract_${randomUUID().slice(0, 8)}`;
  const password = randomUUID();
  const register = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  assert.equal(register.status, 200);
  const { token } = await register.json();
  assert.ok(token);

  let exportArgs = null;
  let applyArgs = null;
  const localClient = {
    exportAllForSync: async (args) => {
      exportArgs = args;
      return { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] };
    },
    applyRemoteSyncChanges: async (changes, options) => {
      applyArgs = { changes, options };
    }
  };

  const synced = await syncWithAccountServer({
    localClient,
    serverUrl: base,
    token,
    persistApiKeys: false
  });
  assert.equal(synced.ok, true);
  assert.deepEqual(exportArgs, { since: '', aiConfigsSince: '', fullAiConfigs: false });
  assert.equal(applyArgs.options.persistApiKeys, false, 'persistApiKeys 应透传给本地合并');
  assert.ok(Array.isArray(applyArgs.changes.aiConfigs));

  await syncWithAccountServer({ localClient, serverUrl: base, token, keyBackfill: true });
  assert.deepEqual(exportArgs, { since: '', aiConfigsSince: '', fullAiConfigs: true }, 'keyBackfill 应触发全量配置导出');

  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: username, password })
  });
  assert.equal(login.status, 200);
  const cookie = String(login.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie.startsWith('yijing_session='));

  const cookieOnly = await fetch(`${base}/api/sync/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ since: null, items: {} })
  });
  assert.equal(cookieOnly.status, 403, '同步接口不接受 Cookie 认证');

  await assert.rejects(
    syncWithAccountServer({ localClient, serverUrl: base, token: 'invalid-token' }),
    (err) => err.status === 401
  );

  await assert.rejects(
    syncWithAccountServer({ localClient, serverUrl: 'http://example.com', token }),
    /HTTPS/
  );
});
