import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAppServer } from '../src/server.mjs';

process.env.YIJING_ADMIN_PASSWORD = randomUUID();

/**
 * 发送 JSON 请求并返回状态码与解析后的响应。
 *
 * @param {string} baseUrl 服务基址
 * @param {string} path 请求路径
 * @param {{ method?: string, token?: string, body?: object }} [options] 请求选项
 * @returns {Promise<{ status: number, data: any }>} 响应
 */
async function requestJson(baseUrl, path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  return { status: res.status, data: text.trim().startsWith('{') ? JSON.parse(text) : text };
}

test('密码策略：至少 8 位且同时包含字母和数字', async (t) => {
  const app = createAppServer({ dbPath: ':memory:', runtimeMode: 'cloud-server' });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;

  for (const password of ['Abc1234', 'abcdefgh', '12345678']) {
    const res = await requestJson(base, '/api/auth/register', {
      method: 'POST',
      body: { username: `weak_${randomUUID().slice(0, 8)}`, password }
    });
    assert.equal(res.status, 400, `弱密码应被拒绝：${password}`);
  }

  const username = `strong_${randomUUID().slice(0, 8)}`;
  const password = `Pass${randomUUID().slice(0, 8)}1`;
  const registered = await requestJson(base, '/api/auth/register', {
    method: 'POST',
    body: { username, password }
  });
  assert.equal(registered.status, 200);
  const token = registered.data.token;

  const weakChange = await requestJson(base, '/api/auth/profile', {
    method: 'PUT',
    token,
    body: { currentPassword: password, newPassword: 'abcdefgh' }
  });
  assert.equal(weakChange.status, 400, '改密同样要校验强度');
});
