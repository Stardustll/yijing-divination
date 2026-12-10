import test from 'node:test';
import assert from 'node:assert/strict';
import { probeServerHealth } from '../web/local-store.js';

test('客户端只认易道服务的健康响应，不把静态首页或其他服务当作可同步后端', async (t) => {
  const healthy = { ok: true, service: 'yijing-divination' };
  for (const [name, response, expected] of [
    ['正常服务', Response.json(healthy), true],
    ['静态站点回退', new Response('<html>首页</html>', { headers: { 'Content-Type': 'text/html' } }), false],
    ['其他 JSON 服务', Response.json({ ok: true }), false],
    ['数据库不可用', Response.json({ ...healthy, ok: false }, { status: 503 }), false]
  ]) {
    await t.test(name, async (t) => {
      t.mock.method(globalThis, 'fetch', async (url) => {
        assert.equal(url, 'https://fixture.invalid/api/health');
        return response;
      });
      const result = await probeServerHealth('https://fixture.invalid/');
      assert.equal(result.status, response.status);
      assert.equal(result.ok, expected);
    });
  }
});
