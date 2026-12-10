import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/db/database.mjs';
import { connectRemoteAccount, syncLocalDbWithRemote } from '../src/sync/sync-engine.mjs';

process.env.YIJING_MASTER_KEY = randomUUID();
process.env.YIJING_ADMIN_PASSWORD = randomUUID();

test('桌面数据归属：首次认领、断开重启、跨用户与同 ID 跨站、旧版混合库', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-sync-owner-'));
  const path = join(dir, 'desktop.db');
  let db = createDatabase(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.forOwner('local').upsertAiConfig({ name: 'private-config', provider: 'openai', model: 'private-model' });
  const requests = [];
  let userId = 'user-A';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(new URL(url).origin, 'https://one.invalid', '换站必须在发送密码或数据之前拒绝');
    if (url.endsWith('/api/auth/login')) return Response.json({ user: { id: userId }, token: randomUUID() });
    requests.push({ url, items: JSON.parse(options.body).items });
    return Response.json({ ok: true, serverTime: new Date().toISOString(), stats: { pushed: 0, pulled: 0, merged: 0 },
      changes: { readings: [], interpretations: [], verifications: [], strategies: [], aiConfigs: [] } });
  });
  const opts = { remoteUrl: 'https://one.invalid', account: 'name', password: randomUUID() };
  await assert.rejects(connectRemoteAccount(db, opts), /明确勾选/);
  assert.equal(requests.length, 0);
  const connect = (extra = {}) => connectRemoteAccount(db, { ...opts, claimLocalData: true, ...extra });
  await connect();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].items.aiConfigs[0].name, 'private-config');
  const first = db.getSyncState({ includeToken: true });
  userId = 'user-B';
  await assert.rejects(connect(), /已绑定其他/);
  assert.deepEqual(db.getSyncState({ includeToken: true }), first);
  db.clearSyncState();
  db.close();
  db = createDatabase(path);
  await assert.rejects(connect(), /已绑定其他/);
  userId = 'user-A';
  await assert.rejects(connect({ remoteUrl: 'https://two.invalid' }), /已绑定其他/);
  assert.equal(requests.length, 1, '失败的连接不能发送任何合并请求');
  assert.equal(db.getSyncState().connected, false);
  await connect({ remoteUrl: 'https://ONE.INVALID:443/' });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].items.aiConfigs[0].model, 'private-model');

  // 模拟有旧会话但无可靠绑定历史的旧版数据库，不能因已有 token 而自动继续上传。
  db.close();
  const old = new DatabaseSync(path);
  old.exec('DROP TABLE desktop_sync_owner');
  old.close();
  db = createDatabase(path);
  assert.equal(db.getSyncState().connected, false);
  await assert.rejects(syncLocalDbWithRemote(db));
  await assert.rejects(connect(), /旧数据库/);
  db.clearSyncState();
  await assert.rejects(connect(), /旧数据库/);
  assert.equal(requests.length, 2);
  assert.equal(db.forOwner('local').listAiConfigs()[0].name, 'private-config');
});
