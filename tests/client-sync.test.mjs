import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/server.mjs';
import { randomUUID } from 'node:crypto';
import { syncLocalDbWithRemote } from '../src/sync/sync-engine.mjs';
import { syncWithAccountServer, loadStoragePrefs, saveStoragePrefs } from '../web/local-store.js';

process.env.YIJING_MASTER_KEY = randomUUID();
process.env.YIJING_ADMIN_PASSWORD = randomUUID();

/** 为浏览器同步客户端提供测试独占的同步偏好存储。 */
function installStorage(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
}

test('浏览器同步：真实云服务注册、凭据鉴权和 v2 合并回执', async t => {
  installStorage(t);
  const server = createAppServer({ dbPath: ':memory:', runtimeMode: 'cloud-server' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const password = 'test-' + crypto.randomUUID();
  const auth = await fetch(base + '/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'sync_reader', password, claimLocalData: true })
  });
  assert.equal(auth.status, 200);
  const { token, claimed } = await auth.json();
  assert.equal(claimed, null);
  saveStoragePrefs({ token, pendingSyncCount: 1 });
  const client = {
    exportAllForSync: async () => ({}),
    applyRemoteSyncChanges: async changes => assert.ok(Array.isArray(changes.readings))
  };
  const result = await syncWithAccountServer({ localClient: client, serverUrl: base, token });
  assert.equal(result.ok, true);
  assert.equal(loadStoragePrefs().lastSyncedAt, result.serverTime);
  assert.equal(loadStoragePrefs().pendingSyncCount, 0);
  await assert.rejects(syncWithAccountServer({ localClient: client, serverUrl: base, token: 'invalid' }), { status: 401 });
});

test('代理回退或不完整回执：浏览器和桌面均不合并、不推进同步进度', async t => {
  installStorage(t);
  saveStoragePrefs({ pendingSyncCount: 2, lastSyncedAt: 'previous' });
  const client = {
    exportAllForSync: async () => ({}),
    applyRemoteSyncChanges: () => assert.fail('无确认不得写入 IndexedDB')
  };
  const db = {
    getSyncState: () => ({ connected: true, remoteUrl: 'https://fixture.invalid', authToken: 'test-token' }),
    exportSyncSnapshot: () => ({}),
    applySyncRecords: () => assert.fail('无确认不得写入 SQLite'),
    setSyncState: () => assert.fail('无确认不得推进游标')
  };
  for (const [type, body] of [['text/html', '<html>首页</html>'], ['application/json', '{"ok":true}']]) {
    await t.test(type, async sub => {
      sub.mock.method(globalThis, 'fetch', async (_url, opts) => {
        assert.equal(JSON.parse(opts.body).protocolVersion, 2);
        return new Response(body, { headers: { 'Content-Type': type } });
      });
      await assert.rejects(syncWithAccountServer({ localClient: client }), /合并回执/);
      await assert.rejects(syncLocalDbWithRemote(db), /合并回执/);
      assert.equal(loadStoragePrefs().pendingSyncCount, 2);
      assert.equal(loadStoragePrefs().lastSyncedAt, 'previous');
    });
  }
});

test('浏览器同步：大于 2 MiB 的多条记录经真实 HTTP 分批写入，最终回执才提交游标', async t => {
  installStorage(t);
  const server = createAppServer({ dbPath: ':memory:', runtimeMode: 'cloud-server' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const auth = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type':'application/json' },
    body: JSON.stringify({ username: 'batch_check', password: randomUUID() }) });
  const { token, user } = await auth.json();
  const now = new Date().toISOString();
  const readings = Array.from({ length: 3 }, (_, i) => ({
    chartId: 'batch-' + i, chart:{ chartId:'batch-' + i, textChart:'卦'.repeat(300000) }, updatedAt:now
  }));
  let receipts = 0;
  saveStoragePrefs({ token, pendingSyncCount:3, lastSyncedAt:'' });
  const client = {
    exportAllForSync: async () => ({ readings }),
    applyRemoteSyncChanges: async () => {
      receipts++;
      assert.equal(loadStoragePrefs().lastSyncedAt, '');
      assert.equal(loadStoragePrefs().pendingSyncCount, 3);
    }
  };
  const result = await syncWithAccountServer({ localClient:client, serverUrl:base, token });
  assert.equal(receipts, 2);
  assert.equal(result.stats.pushed, 3);
  assert.equal(loadStoragePrefs().lastSyncedAt, result.serverTime);
  for (const r of readings) assert.equal(server.db.getReading(r.chartId,user.id).chart.textChart.length,300000);
});
