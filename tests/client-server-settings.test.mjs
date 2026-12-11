import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createAppServer } from '../src/server.mjs';

process.env.YIJING_MASTER_KEY = randomUUID();
process.env.YIJING_ADMIN_PASSWORD = randomUUID();

/**
 * 启动测试用回环 HTTP 服务。
 * @param {object} options createAppServer 配置
 * @returns {Promise<{server: import('node:http').Server, baseUrl: string}>} 服务与基址
 */
async function startServer(options) {
  const server = createAppServer({ rateLimit: false, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

/**
 * 发送 JSON HTTP 请求并解析响应。
 * @param {string} baseUrl 服务基址
 * @param {string} pathname API 路径
 * @param {{method?: string, body?: object, headers?: Record<string,string>}} [options] 请求选项
 * @returns {Promise<{status:number, headers:Headers, body:any}>} HTTP 响应
 */
async function requestJson(baseUrl, pathname, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { Origin: baseUrl, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}

/**
 * 生成唯一的本地手工排盘数据。
 * @param {string} question 本次记录的区分文本
 * @returns {object} 排盘 API 请求体
 */
function divineBody(question) {
  return {
    mode: 'liuyao',
    method: 'manual',
    lines: [8, 6, 7, 7, 7, 7],
    question,
    category: 'health',
    ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }
  };
}

test('桌面服务器设置：默认值、覆盖、重置、重启恢复及不同服务器数据隔离', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'client-server-settings-'));
  const dbPath = join(dir, 'client.db');
  const defaultServerUrl = 'https://default.example';
  let app = await startServer({ dbPath, runtimeMode: 'desktop', cloudServerUrl: defaultServerUrl });
  t.after(async () => {
    if (app?.server?.listening) await new Promise((resolve) => app.server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  let settings = await requestJson(app.baseUrl, '/api/client/server');
  assert.equal(settings.status, 200);
  assert.equal(settings.body.defaultServerUrl, defaultServerUrl);
  assert.equal(settings.body.serverUrl, defaultServerUrl);
  assert.equal(settings.body.customServerUrl, null);
  assert.equal(settings.body.usesDefault, true);
  assert.equal(settings.body.sync.connected, false);

  let meta = await requestJson(app.baseUrl, '/api/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.body.cloudServerUrl, defaultServerUrl);
  assert.deepEqual(meta.body.clientServer, settings.body);

  const aCast = await requestJson(app.baseUrl, '/api/divine', { method: 'POST', body: divineBody('server-A-record') });
  assert.equal(aCast.status, 200);
  assert.ok(aCast.body.chartId);

  const customServerUrl = 'https://other.example';
  const switched = await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: customServerUrl } });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.serverUrl, customServerUrl);
  assert.equal(switched.body.customServerUrl, customServerUrl);
  assert.equal(switched.body.usesDefault, false);
  assert.equal(app.server.cloudServerUrl, customServerUrl);

  const bBefore = await requestJson(app.baseUrl, '/api/readings');
  assert.equal(bBefore.status, 200);
  assert.equal(bBefore.body.items.some((item) => item.question === 'server-A-record'), false);
  const bCast = await requestJson(app.baseUrl, '/api/divine', { method: 'POST', body: divineBody('server-B-record') });
  assert.equal(bCast.status, 200);

  const settingsPath = `${dbPath}.client-server.json`;
  assert.equal(existsSync(settingsPath), true);
  const storedSettings = readFileSync(settingsPath, 'utf8');
  assert.match(storedSettings, /other\.example/);
  assert.doesNotMatch(storedSettings, /password|token|credential/i);

  await new Promise((resolve) => app.server.close(resolve));
  app = await startServer({ dbPath, runtimeMode: 'desktop', cloudServerUrl: defaultServerUrl });
  settings = await requestJson(app.baseUrl, '/api/client/server');
  assert.equal(settings.body.serverUrl, customServerUrl, '重启后应恢复用户选择');
  assert.equal(settings.body.usesDefault, false);
  meta = await requestJson(app.baseUrl, '/api/meta');
  assert.equal(meta.body.cloudServerUrl, customServerUrl);
  assert.equal(meta.body.clientServer.serverUrl, customServerUrl);
  const bAfterRestart = await requestJson(app.baseUrl, '/api/readings');
  assert.equal(bAfterRestart.body.items.some((item) => item.question === 'server-B-record'), true);
  assert.equal(bAfterRestart.body.items.some((item) => item.question === 'server-A-record'), false);

  const reset = await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: null } });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.serverUrl, defaultServerUrl);
  assert.equal(reset.body.customServerUrl, null);
  assert.equal(reset.body.usesDefault, true);
  const restoredA = await requestJson(app.baseUrl, '/api/readings');
  assert.equal(restoredA.body.items.some((item) => item.question === 'server-A-record'), true);
  assert.equal(restoredA.body.items.some((item) => item.question === 'server-B-record'), false);
});

test('桌面服务器设置：保持原库映射，发行默认地址升级后旧库数据仍跟随原服务器', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'client-server-default-migration-'));
  const dbPath = join(dir, 'client.db');
  let app = await startServer({ dbPath, runtimeMode: 'local-app', cloudServerUrl: 'https://release-one.example' });
  t.after(async () => {
    if (app?.server?.listening) await new Promise((resolve) => app.server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  await requestJson(app.baseUrl, '/api/divine', { method: 'POST', body: divineBody('release-one-record') });
  await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: 'https://custom.example' } });
  await requestJson(app.baseUrl, '/api/divine', { method: 'POST', body: divineBody('custom-record') });
  await new Promise((resolve) => app.server.close(resolve));

  app = await startServer({ dbPath, runtimeMode: 'local-app', cloudServerUrl: 'https://release-two.example' });
  let settings = await requestJson(app.baseUrl, '/api/client/server');
  assert.equal(settings.body.defaultServerUrl, 'https://release-two.example');
  assert.equal(settings.body.serverUrl, 'https://custom.example');
  const reset = await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: null } });
  assert.equal(reset.body.serverUrl, 'https://release-two.example');
  let readings = await requestJson(app.baseUrl, '/api/readings');
  assert.equal(readings.body.items.some((item) => item.question === 'release-one-record'), false);

  settings = await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: 'https://release-one.example' } });
  assert.equal(settings.body.serverUrl, 'https://release-one.example');
  readings = await requestJson(app.baseUrl, '/api/readings');
  assert.equal(readings.body.items.some((item) => item.question === 'release-one-record'), true);
  assert.equal(readings.body.items.some((item) => item.question === 'custom-record'), false);
});

test('桌面服务器设置：同地址选择不退出账号；换站断开会话但不联系旧服务器或清除归属锁', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'client-server-session-'));
  const dbPath = join(dir, 'client.db');
  const remoteRequests = [];
  const remote = createHttpServer((req, res) => {
    remoteRequests.push({ path: req.url, authorization: req.headers.authorization });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((resolve) => remote.listen(0, '127.0.0.1', resolve));
  const remoteUrl = `http://127.0.0.1:${remote.address().port}`;
  const defaultServerUrl = 'https://default.example';
  const app = await startServer({ dbPath, runtimeMode: 'desktop', cloudServerUrl: defaultServerUrl });
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await new Promise((resolve) => remote.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  const username = `member_${randomUUID().slice(0, 8)}`;
  const password = `pwd-${randomUUID()}`;
  const register = await requestJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username, password, claimLocalData: true }
  });
  assert.equal(register.status, 200);
  const token = register.body.token;
  assert.ok(token);
  await requestJson(app.baseUrl, '/api/divine', { method: 'POST', body: divineBody('must-not-auto-upload') });

  app.server.db.setSyncState({
    remoteUrl,
    user: { id: register.body.user.id, username },
    authToken: 'fixture-sync-token',
    claimLocalData: true
  });
  assert.equal(app.server.db.getSyncState().connected, true);

  const same = await requestJson(app.baseUrl, '/api/client/server', {
    method: 'PUT',
    body: { serverUrl: defaultServerUrl },
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(same.status, 200);
  const stillAuthenticated = await requestJson(app.baseUrl, '/api/meta', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(stillAuthenticated.body.auth.authenticated, true);
  assert.equal(app.server.db.getSyncState().connected, true);

  const originalDb = app.server.db;
  const switched = await requestJson(app.baseUrl, '/api/client/server', {
    method: 'PUT',
    body: { serverUrl: 'https://second.example' },
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(switched.status, 200);
  assert.match(switched.headers.get('set-cookie') || '', /Max-Age=0/);
  assert.equal(originalDb.getSyncState().connected, false);
  assert.deepEqual(remoteRequests, [], '换站不能向旧服务器自动上传或发出登出请求');
  assert.throws(
    () => originalDb.checkDesktopSyncDestination('https://third.example', register.body.user.id),
    /已绑定其他服务器或账号/,
    '必须保留 desktop_sync_owner 归属锁'
  );

  await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: null } });
  const oldTokenMeta = await requestJson(app.baseUrl, '/api/meta', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(oldTokenMeta.body.auth.authenticated, false, '切换离开后返回原库也必须撤销旧会话');
});

test('桌面服务器设置：:memory: 在进程内按 origin 隔离并可切回', async (t) => {
  const app = await startServer({ dbPath: ':memory:', runtimeMode: 'desktop', cloudServerUrl: 'https://default.example' });
  t.after(() => new Promise((resolve) => app.server.close(resolve)));

  await requestJson(app.baseUrl, '/api/divine', { method: 'POST', body: divineBody('memory-A') });
  const switchB = await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: 'https://memory-b.example' } });
  assert.equal(switchB.status, 200);
  let readings = await requestJson(app.baseUrl, '/api/readings');
  assert.equal(readings.body.items.some((item) => item.question === 'memory-A'), false);
  await requestJson(app.baseUrl, '/api/divine', { method: 'POST', body: divineBody('memory-B') });
  await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: null } });
  readings = await requestJson(app.baseUrl, '/api/readings');
  assert.equal(readings.body.items.some((item) => item.question === 'memory-A'), true);
  assert.equal(readings.body.items.some((item) => item.question === 'memory-B'), false);
});

test('浏览器模式：服务器设置 API 不可用，meta.cloudServerUrl 使用打开页面的 origin', async (t) => {
  for (const runtimeMode of ['web-server', 'cloud-server']) {
    await t.test(runtimeMode, async (sub) => {
      const app = await startServer({ dbPath: ':memory:', runtimeMode, cloudServerUrl: 'https://release-config.example', trustProxy: true });
      sub.after(() => new Promise((resolve) => app.server.close(resolve)));

      const settings = await requestJson(app.baseUrl, '/api/client/server');
      assert.equal(settings.status, 404);
      const put = await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: 'https://other.example' } });
      assert.equal(put.status, 404);
      const openedOrigin = new URL(app.baseUrl);
      const meta = await requestJson(app.baseUrl, '/api/meta', {
        headers: { Origin: `https://${openedOrigin.host}` }
      });
      assert.equal(meta.status, 200);
      assert.equal(meta.body.cloudServerUrl, `https://${openedOrigin.host}`);
      assert.equal(Object.hasOwn(meta.body, 'clientServer'), false);

      const proxyMeta = await new Promise((resolve, reject) => {
        const request = httpRequest({
          hostname: openedOrigin.hostname,
          port: openedOrigin.port,
          path: '/api/meta',
          headers: { host: 'proxied.example:9443', 'x-forwarded-proto': 'https' }
        }, (response) => {
          let raw = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => { raw += chunk; });
          response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(raw) }));
        });
        request.on('error', reject);
        request.end();
      });
      assert.equal(proxyMeta.status, 200);
      assert.equal(proxyMeta.body.cloudServerUrl, 'https://proxied.example:9443');
    });
  }
});

test('桌面服务器设置：URL 只接受 HTTPS 根地址，HTTP 只允许回环；拒绝跨站请求', async (t) => {
  const app = await startServer({ dbPath: ':memory:', runtimeMode: 'desktop', cloudServerUrl: 'https://default.example' });
  t.after(() => new Promise((resolve) => app.server.close(resolve)));

  for (const serverUrl of [
    '',
    'http://example.com',
    'https://user:pass@example.com',
    'https://example.com/path',
    'https://example.com/?q=1',
    'https://example.com/#fragment',
    'https://example.com\\path',
    'not-a-url'
  ]) {
    const response = await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl } });
    assert.equal(response.status, 400, `应拒绝 ${serverUrl}`);
  }

  const loopback = await requestJson(app.baseUrl, '/api/client/server', {
    method: 'PUT',
    body: { serverUrl: 'http://127.0.0.1:9444///' }
  });
  assert.equal(loopback.status, 200);
  assert.equal(loopback.body.serverUrl, 'http://127.0.0.1:9444');

  const crossSite = await requestJson(app.baseUrl, '/api/client/server', {
    method: 'PUT',
    body: { serverUrl: 'https://cross-site.example' },
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(crossSite.status, 403);
  const crossSiteRead = await requestJson(app.baseUrl, '/api/client/server', {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(crossSiteRead.status, 403);
});

test('桌面服务器设置：其他数据库写请求进行中时以 409 阻止切换', async (t) => {
  const app = await startServer({ dbPath: ':memory:', runtimeMode: 'desktop', cloudServerUrl: 'https://default.example' });
  t.after(() => new Promise((resolve) => app.server.close(resolve)));

  const address = new URL(app.baseUrl);
  let resolvePending;
  let rejectPending;
  const pendingResponse = new Promise((resolve, reject) => {
    resolvePending = resolve;
    rejectPending = reject;
  });
  const pending = httpRequest({
    hostname: address.hostname,
    port: address.port,
    path: '/api/readings/import',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, (response) => {
    let raw = '';
    response.setEncoding('utf8');
    response.on('data', (chunk) => { raw += chunk; });
    response.on('end', () => resolvePending({ status: response.statusCode, body: raw }));
  });
  pending.on('error', rejectPending);
  pending.write('[');
  await new Promise((resolve) => setTimeout(resolve, 40));

  const busy = await requestJson(app.baseUrl, '/api/client/server', {
    method: 'PUT',
    body: { serverUrl: 'https://busy-switch.example' }
  });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, 'SERVER_BUSY');
  assert.equal(app.server.cloudServerUrl, 'https://default.example');

  pending.end(']');
  const completed = await pendingResponse;
  assert.equal(completed.status, 200);
});

test('桌面服务器设置：用户地址即使与新版发行默认相同，也应保留显式选择', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'client-server-explicit-choice-'));
  const dbPath = join(dir, 'client.db');
  let app = await startServer({ dbPath, runtimeMode: 'desktop', cloudServerUrl: 'https://release-one.example' });
  t.after(async () => {
    if (app.server.listening) await new Promise(resolve => app.server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: 'https://chosen.example' } });
  await new Promise(resolve => app.server.close(resolve));
  app = await startServer({ dbPath, runtimeMode: 'desktop', cloudServerUrl: 'https://chosen.example' });
  let settings = await requestJson(app.baseUrl, '/api/client/server');
  assert.equal(settings.body.customServerUrl, 'https://chosen.example');
  assert.equal(settings.body.usesDefault, false);
  await new Promise(resolve => app.server.close(resolve));
  app = await startServer({ dbPath, runtimeMode: 'desktop', cloudServerUrl: 'https://release-three.example' });
  settings = await requestJson(app.baseUrl, '/api/client/server');
  assert.equal(settings.body.serverUrl, 'https://chosen.example');
});

test('空的发行默认地址保持离线，显式恢复仍可成功', async (t) => {
  const app = await startServer({ dbPath: ':memory:', runtimeMode: 'desktop', cloudServerUrl: '' });
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  const current = await requestJson(app.baseUrl, '/api/client/server');
  assert.equal(current.status, 200);
  assert.equal(current.body.serverUrl, '');
  assert.equal(current.body.defaultServerUrl, '');
  const reset = await requestJson(app.baseUrl, '/api/client/server', { method: 'PUT', body: { serverUrl: null } });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.serverUrl, '');
  assert.equal(reset.body.usesDefault, true);
});
