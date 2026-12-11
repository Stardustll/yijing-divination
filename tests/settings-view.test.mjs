import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

test('设置视图：独立视图、账号中心迁移与桌面/移动入口', () => {
  const html = readFileSync(join(ROOT, 'web', 'index.html'), 'utf8');
  const appJs = readFileSync(join(ROOT, 'web', 'app.js'), 'utf8');
  const sw = readFileSync(join(ROOT, 'web', 'sw.js'), 'utf8');

  assert.match(html, /id="view-settings"/, '必须存在独立设置视图');
  assert.match(html, /id="settings-account-slot"/, '设置页必须提供账号中心挂载点');
  assert.ok((html.match(/data-view="settings"/g) || []).length >= 2, '桌面侧栏与移动底栏都应有设置入口');
  assert.match(appJs, /settingsAccountSlot\.appendChild\(accountBody\)/, '账号中心应迁移进设置视图');
  assert.match(appJs, /settings: \{ title: '设置'/, 'VIEW_META 必须包含设置页');
  assert.match(appJs, /switchView\('settings'\)/, '账号入口应切换到设置视图');
  assert.match(sw, /CACHE_PREFIX \+ 'v10'/, '设置页改版需更新 Service Worker 缓存版本');
});
