import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAppServer } from '../src/server.mjs';

process.env.YIJING_ADMIN_PASSWORD = randomUUID();

test('会话 Cookie：可信代理转发 HTTPS 时加 Secure，直连 HTTP 不加', async (t) => {
  const app = createAppServer({ dbPath: ':memory:', runtimeMode: 'cloud-server', trustProxy: true });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;

  const username = `cookie_user_${randomUUID().slice(0, 8)}`;
  const password = randomUUID();
  const register = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  assert.equal(register.status, 200);
  const directCookie = String(register.headers.get('set-cookie') || '');
  assert.ok(directCookie.includes('HttpOnly'));
  assert.equal(directCookie.includes('Secure'), false, '直连 HTTP 不应加 Secure');

  const proxied = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
    body: JSON.stringify({ account: username, password })
  });
  assert.equal(proxied.status, 200);
  assert.match(String(proxied.headers.get('set-cookie') || ''), /;\s*Secure/, '可信代理转发 HTTPS 时应加 Secure');
});
