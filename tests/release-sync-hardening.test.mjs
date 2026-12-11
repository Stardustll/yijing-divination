import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAppServer } from '../src/server.mjs';
import { extractAuthToken, generateSessionToken } from '../src/auth/auth.mjs';
import { encodeSyncBatches } from '../web/sync-batches.mjs';
import { divine } from '../src/core/divine.mjs';
import { divineOffline, DEFAULT_STRATEGY_CONFIG } from '../web/offline-engine.js';

test('云端缺少主密钥或初始口令时，先终止启动而不是创建 SQLite 文件', t => {
  const dir = mkdtempSync(join(tmpdir(), 'yijing-cloud-'));
  const dbPath = join(dir, 'empty.db');
  for (const name of ['YIJING_MASTER_KEY', 'YIJING_ADMIN_PASSWORD']) {
    const original = process.env[name];
    t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
    delete process.env[name];
  }
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  assert.throws(() => createAppServer({ dbPath, runtimeMode: 'cloud-server' }), /YIJING_MASTER_KEY/);
  process.env.YIJING_MASTER_KEY = crypto.randomUUID();
  assert.throws(() => createAppServer({ dbPath, runtimeMode: 'cloud-server' }), /YIJING_ADMIN_PASSWORD/);
  assert.equal(existsSync(dbPath), false);
});

test('不合法的会话 Cookie 不抛出异常，正常 Cookie 和 Bearer 仍被识别', () => {
  const { token } = generateSessionToken();
  assert.equal(extractAuthToken({ headers: { cookie: 'yijing_session=%' } }), null);
  assert.equal(extractAuthToken({ headers: { cookie: 'yijing_session=' + token } }), token);
  assert.equal(extractAuthToken({ headers: { authorization: 'Bearer ' + token } }), token);
});

test('Skill 文件操作拒绝非同源网页，判断不信任代理转发的地址', async t => {
  const server = createAppServer({ dbPath: ':memory:', runtimeMode: 'desktop', trustProxy: true });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/skill/harnesses';
  const res = await fetch(url, { headers: { Origin: 'https://fixture.invalid', 'X-Forwarded-For': '127.0.0.1' } });
  assert.equal(res.status, 403);
});

test('同步分批按 UTF-8 字节预算，保留父子记录顺序且无遗漏', () => {
  const readings = Array.from({ length: 8 }, (_, i) => ({chartId:'r' + i, question:'卦'.repeat(25)}));
  const payload = {protocolVersion:2, items:{readings, verifications:[{chartId:'r7'}], strategies:[{version:2}]}};
  const batches = encodeSyncBatches(payload, 280);
  assert.ok(batches.length > 1);
  assert.ok(batches.every(body => Buffer.byteLength(body) <= 280));
  const items = batches.map(b => JSON.parse(b).items);
  assert.deepEqual(items.flatMap(i => i.readings),readings);
  assert.ok(items[0].strategies.length && items.at(-1).verifications.length);
  assert.throws(() => encodeSyncBatches({items:{readings:[{question:'卦'.repeat(200)}]}},280),{status:413});
});

test('PWA 只删除自己作用域内的旧缓存，不处理业务 API 或其他应用资源', async () => {
  const handlers = {}, removed = [];
  const scope = 'https://site.invalid/folio/';
  const prefix = 'yijing-folio:' + scope + ':static:';
  vm.runInNewContext(readFileSync(new URL('../web/sw.js',import.meta.url),'utf8'), {
    URL, self:{registration:{scope}, location:new URL(scope),clients:{claim(){}},addEventListener:(k,v)=>{handlers[k]=v;}},
    caches:{keys:async()=>[prefix+'v0',prefix+'v9','yijing-folio:https://site.invalid/other/:static:v0','unrelated'],delete:async k=>removed.push(k)}
  });
  let done;
  handlers.activate({waitUntil:p=>{done=p;}});
  await done;
  assert.deepEqual(removed,[prefix+'v0']);
  for (const path of ['api/account/export','../other/app.js']) {
    handlers.fetch({request:{url:new URL(path,scope).href,method:'GET'},respondWith:()=>assert.fail('must not cache this request')});
  }
});

test('同一策略与固定输入：线上离线均遵守占类默认流派，显式选择优先', async t => {
  t.mock.method(globalThis,'fetch',async path=>Response.json(JSON.parse(readFileSync(new URL('../src/data/'+path.split('/').pop(),import.meta.url),'utf8'))));
  const config=structuredClone(DEFAULT_STRATEGY_CONFIG);
  config.castingStrategy.categoryPreferredMode={career:'meihua'};
  const input={category:'career',method:'manual',lines:[7,8,9,7,6,8],datetime:'2026-05-12T15:30:00+08:00',strategy:{config}};
  for (const mode of [undefined,'zhouyi']) {
    assert.equal((await divineOffline({...input,mode})).mode,divine({...input,mode}).mode);
  }
});
