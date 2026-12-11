import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

test('登录同步：移除认领勾选，自动合并并支持首次冲突选择', () => {
  const html = readFileSync(join(ROOT, 'web', 'index.html'), 'utf8');
  const appJs = readFileSync(join(ROOT, 'web', 'app.js'), 'utf8');
  const server = readFileSync(join(ROOT, 'src', 'server.mjs'), 'utf8');
  const engine = readFileSync(join(ROOT, 'src', 'sync', 'sync-engine.mjs'), 'utf8');

  assert.equal(html.includes('auth-claim-local'), false, '登录表单不应再显示认领勾选');
  assert.match(appJs, /promptSyncConflicts/, '登录时应提示冲突选择');
  assert.match(appJs, /preview: true/, '桌面登录应先获取预览再执行同步');
  assert.match(appJs, /fetchRemoteSyncSnapshot/, '浏览器登录应读取云端快照');
  assert.match(appJs, /conflictPolicy: syncConflictPolicy/, '浏览器同步应携带冲突策略');
  assert.match(server, /pathname === '\/api\/sync\/preview'/, '本地服务应提供同步预览接口');
  assert.match(server, /pathname === '\/api\/sync\/snapshot'/, '服务端应提供只读快照接口');
  assert.match(engine, /conflictPolicy === 'local'/, '同步引擎应支持保留本机策略');
  assert.match(engine, /forceKeys: conflictPolicy === 'cloud'/, '同步引擎应支持保留云端强制覆盖');
});
