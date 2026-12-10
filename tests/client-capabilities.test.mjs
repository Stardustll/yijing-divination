import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/server.mjs';
import { randomUUID } from 'node:crypto';

process.env.YIJING_MASTER_KEY = randomUUID();
process.env.YIJING_ADMIN_PASSWORD = randomUUID();

for (const mode of ['web-server', 'cloud-server', 'desktop', 'local-app']) {
  test(`Skill installation capability: ${mode}`, async t => {
    const server = createAppServer({ runtimeMode: mode, dbPath: ':memory:' });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const api = `http://127.0.0.1:${server.address().port}/api`;
    const meta = await fetch(api + '/meta').then(r => r.json());
    const supported = mode === 'desktop' || mode === 'local-app';
    assert.equal(meta.supportsLocalHarnessInstall, supported);
    assert.equal(meta.capabilities.localHarnessInstall, supported);
    if (!supported) {
      const scan = await fetch(api + '/skill/harnesses').then(r => r.json());
      assert.equal(scan.supported, false);
      assert.deepEqual(scan.harnesses, []);
      for (const [method, route] of [['POST', 'install'], ['POST', 'uninstall'], ['DELETE', 'uninstall']]) {
        const response = await fetch(api + '/skill/' + route, { method, body: '{}' });
        assert.equal(response.status, 400);
        assert.equal((await response.json()).supported, false);
      }
    }
  });
}
