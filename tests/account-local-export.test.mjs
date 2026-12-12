import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppServer } from '../src/server.mjs';

/**
 * 启动隔离的桌面模式服务实例。
 * @param {string} dbPath 隔离数据库路径。
 * @returns {Promise<{ baseUrl: string, close: () => Promise<void> }>} 服务句柄。
 */
async function startDesktopServer(dbPath) {
  const server = createAppServer({ rateLimit: false, runtimeMode: 'desktop', dbPath });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose()))
  };
}

test('桌面端未登录：本地库导出/导入端点读写 SQLite 且结构完整', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-local-export-'));
  const dbPath = join(workDir, 'local.db');
  const app = await startDesktopServer(dbPath);

  t.after(async () => {
    await app.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${dbPath}${suffix}`;
      if (existsSync(file)) rmSync(file, { force: true });
    }
    rmSync(workDir, { recursive: true, force: true });
  });

  const blocked = await fetch(`${app.baseUrl}/api/account/local-export`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(blocked.status, 403, '跨源请求必须被拒绝');

  const exportRes = await fetch(`${app.baseUrl}/api/account/local-export`, { headers: { Accept: 'application/json' } });
  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.headers.get('cache-control'), 'no-store');
  const bundle = await exportRes.json();
  for (const key of ['readings', 'verifications', 'interpretations', 'strategies', 'aiConfigs']) {
    assert.ok(Array.isArray(bundle[key]), `本地导出缺少数组字段 ${key}`);
  }

  const importRes = await fetch(`${app.baseUrl}/api/account/local-import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bundle)
  });
  assert.equal(importRes.status, 200);
  const imported = await importRes.json();
  assert.equal(imported.ok, true);
  assert.equal(typeof imported.imported, 'object');
  assert.equal(typeof imported.imported.aiConfigs, 'number');
});
