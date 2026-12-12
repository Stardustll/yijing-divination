import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

test('设置视图：账号登录与中心保持独立，设置只展示应用偏好', () => {
  const html = readFileSync(join(ROOT, 'web', 'index.html'), 'utf8');
  const appJs = readFileSync(join(ROOT, 'web', 'app.js'), 'utf8');
  const sw = readFileSync(join(ROOT, 'web', 'sw.js'), 'utf8');

  assert.match(html, /id="view-settings"/, '必须存在独立设置视图');
  const settingsMarkup = html.split('id="view-settings"')[1].split('<!-- 视图七')[0];
  assert.doesNotMatch(settingsMarkup, /登录|注册|账号与同步|用户中心/, '设置页不应包含账号登录与账号管理内容');
  assert.doesNotMatch(html, /settings-account-slot|settings-account-title/, '设置页不应包含账号管理挂载点');
  assert.match(html, /id="account-guest-panel" class="drawer-form"/, '登录/注册面板应留在独立账号中心');
  assert.match(html, /id="account-user-panel" class="drawer-form account-user-center is-hidden"/, '登录后的账号中心也应留在独立容器');
  assert.ok((html.match(/data-view="settings"/g) || []).length >= 2, '桌面侧栏与移动底栏都应有设置入口');
  assert.match(appJs, /const drawer = document\.getElementById\('account-drawer'\)/, '登录入口应打开独立账号抽屉');
  assert.match(appJs, /drawer\.classList\.add\('is-open'\)/, '账号抽屉应使用独立打开状态');
  assert.match(appJs, /settings: \{ title: '设置'/, 'VIEW_META 必须包含设置页');
  assert.match(appJs, /settingsRuntimeLabel\.textContent = state\.connection\.serverHealthy \? '在线' : \(isProbing \? '检测中' : '离线'\)/, '设置页状态应反映当前服务探测结果');
  const healthProbe = appJs.split('export async function runHealthProbe')[1].split('\n}\n')[0];
  assert.doesNotMatch(healthProbe, /if \(!onlineNow \|\| !canReachServer\)/, '不能仅因 Android WebView 的 navigator.onLine 误报而跳过真实服务探测');
  assert.match(healthProbe, /state\.connection\.online = onlineHint \|\| res\.ok/, '服务探测成功时应覆盖平台误报的离线状态');
  assert.match(appJs, /const disclosure = document\.getElementById\('client-server-settings'\)/, '服务器地址设置应由底部折叠项控制');
  assert.match(html, /<details id="client-server-settings" class="client-server-disclosure is-hidden">\s*<summary[^>]*>修改服务器地址<\/summary>/, '登录抽屉底部的服务器地址设置应默认收起');
  assert.match(appJs, /const wasOpen = state\.accountDrawerOpen/, '账号按钮继续打开独立账号中心');
  assert.doesNotMatch(appJs, /state\.accountDrawerOpen = false;\s*switchView\('settings'\)/, '已登录账号入口不应跳入设置页');
  assert.match(settingsMarkup, /id="btn-settings-export-data"/, '设置页应提供数据导出入口');
  assert.match(settingsMarkup, /id="btn-settings-import-data"/, '设置页应提供数据导入入口');
  assert.match(appJs, /btn-settings-export-data'\)\.addEventListener\('click', \(\) => \{/, '导出按钮应读取范围与 Key 选项');
  assert.match(appJs, /data-backup-scope/, '导出应读取备份范围勾选');
  assert.match(appJs, /settings-backup-include-keys'\)\.checked/, '导出应读取是否包含 API Key');
  assert.match(settingsMarkup, /data-backup-scope="readings"/, '设置页应提供备份范围勾选');
  assert.match(settingsMarkup, /id="settings-backup-include-keys"/, '设置页应提供 API Key 备份开关');
  assert.match(settingsMarkup, /id="settings-backup-format"/, '设置页应提供导出格式选择');
  assert.match(appJs, /format: document\.getElementById\('settings-backup-format'\)\.value/, '导出应读取所选格式');
  assert.match(appJs, /仍然导出明文/, '明文导出必须提示泄露风险');
  assert.match(appJs, /encryptBackup\(picked, password\)/, '加密格式应输出加密信封');
  assert.match(appJs, /isEncryptedBackup\(raw\)/, '导入应识别加密备份并提示密码');
  assert.match(appJs, /btn-settings-import-data'\)\.addEventListener\('click'/, '导入按钮应打开文件选择');
  assert.match(sw, /CACHE_PREFIX \+ 'v17'/, '静态资源改动需更新 Service Worker 缓存版本');
  assert.match(sw, /'\.\/backup-crypto\.js'/, '备份加密模块必须进入离线缓存');
});
