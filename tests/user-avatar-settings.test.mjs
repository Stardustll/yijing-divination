import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { MAX_AVATAR_URL_BYTES, VALID_AVATAR_PRESETS, validateAvatarUrl } from '../src/auth/auth.mjs';
import { createDatabase } from '../src/db/database.mjs';
import { SCHEMA_VERSION } from '../src/db/schema.mjs';
import { createAppServer } from '../src/server.mjs';

process.env.YIJING_ADMIN_PASSWORD = process.env.YIJING_ADMIN_PASSWORD || 'AdminPassword#2026';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');

/**
 * 清理 SQLite 主库及 WAL/SHM 附属文件。
 *
 * @param {string} dbPath 数据库文件路径
 */
function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`;
    if (existsSync(file)) rmSync(file, { force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * 发送 JSON HTTP 请求并返回状态码与响应体。
 *
 * @param {string} baseUrl 服务基址
 * @param {string} path 请求路径
 * @param {object} [options] 请求选项
 * @returns {Promise<{ status: number, data: any }>} 响应结果
 */
async function reqJson(baseUrl, path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  const trimmed = text.trim();
  const data = trimmed.startsWith('{') || trimmed.startsWith('[') ? JSON.parse(text) : text;
  return { status: res.status, data };
}

test('用户头像-1：validateAvatarUrl 放行合法预设与 PNG/JPEG/WebP Data URL 并拦截 SVG/外链/超限载荷', () => {
  assert.equal(validateAvatarUrl(null), '');
  assert.equal(validateAvatarUrl(''), '');
  for (const preset of VALID_AVATAR_PRESETS) {
    assert.equal(validateAvatarUrl(`preset:${preset}`), '');
  }
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.equal(validateAvatarUrl(tinyPng), '');
  assert.equal(validateAvatarUrl('data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='), '');

  assert.notEqual(validateAvatarUrl('preset:unknown_badge'), '');
  assert.notEqual(validateAvatarUrl('https://evil.example.com/avatar.png'), '');
  assert.notEqual(validateAvatarUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), '');
  assert.notEqual(validateAvatarUrl(`data:image/png;base64,${'A'.repeat(MAX_AVATAR_URL_BYTES + 10)}`), '');
});

test('用户头像-2：v4 旧库自动迁移新增 avatar_url 列且保留原有用户数据', (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-avatar-mig-'));
  const dbPath = join(workDir, 'v4.sqlite');
  let db = null;
  t.after(() => {
    if (db) db.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      bio TEXT NOT NULL DEFAULT '',
      invited_by TEXT,
      invite_code TEXT,
      register_note TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT,
      reviewed_at TEXT,
      review_note TEXT NOT NULL DEFAULT '',
      last_login_at TEXT,
      login_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at)
    VALUES ('usr_legacy', 'legacy_user', '旧版易友', 'scrypt$00$00', 'user', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    PRAGMA user_version = 4;
  `);
  raw.close();

  db = createDatabase(dbPath, { keyring: false });
  const user = db.getUserById('usr_legacy');
  assert.equal(user.username, 'legacy_user');
  assert.equal(user.avatarUrl, null);

  const checkRaw = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const cols = new Set(checkRaw.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
    assert.ok(cols.has('avatar_url'), 'users 表必须迁移出 avatar_url 列');
    assert.equal(Number(checkRaw.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  } finally {
    checkRaw.close();
  }
});

test('用户头像-3：资料更新支持预设头像/自定义图片持久化、管理员列表回显、恢复默认与审计记录', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-avatar-api-'));
  const dbPath = join(workDir, 'api.sqlite');
  const server = createAppServer({ dbPath, runtimeMode: 'web-server', rateLimit: false });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    await new Promise((resolveClose) => server.close(resolveClose));
    server.db.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: process.env.YIJING_ADMIN_USERNAME || 'admin', password: process.env.YIJING_ADMIN_PASSWORD }
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  const regRes = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'avatar_user', password: 'UserPass123', displayName: '青竹居士' }
  });
  assert.equal(regRes.status, 200);
  const userToken = regRes.data.token;
  assert.equal(regRes.data.user.avatarUrl, null);

  // 1. 拒收 SVG / 外链非法头像
  const badAvatar = await reqJson(baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token: userToken,
    body: { avatarUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }
  });
  assert.equal(badAvatar.status, 400);

  // 2. 设置预设头像
  const presetSave = await reqJson(baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token: userToken,
    body: { avatarUrl: 'preset:taiji' }
  });
  assert.equal(presetSave.status, 200);
  assert.equal(presetSave.data.user.avatarUrl, 'preset:taiji');

  // 3. 上传 PNG Data URL 头像并校验 /api/auth/me 与管理员列表可见
  const pngAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const imgSave = await reqJson(baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token: userToken,
    body: { displayName: '太极竹客', avatarUrl: pngAvatar }
  });
  assert.equal(imgSave.status, 200);
  assert.equal(imgSave.data.user.avatarUrl, pngAvatar);

  const meRes = await reqJson(baseUrl, '/api/auth/me', { token: userToken });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.data.user.avatarUrl, pngAvatar);

  const adminUsers = await reqJson(baseUrl, '/api/admin/users?search=avatar_user', { token: adminToken });
  assert.equal(adminUsers.status, 200);
  assert.equal(adminUsers.data.items[0].avatarUrl, pngAvatar);

  // 4. 恢复默认空头像
  const resetSave = await reqJson(baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token: userToken,
    body: { avatarUrl: '' }
  });
  assert.equal(resetSave.status, 200);
  assert.equal(resetSave.data.user.avatarUrl, null);

  // 5. 校验审计日志记录了 avatarUrl 变更
  const auditRes = await reqJson(baseUrl, '/api/admin/audit-logs?action=auth.profile_update&limit=10', { token: adminToken });
  assert.equal(auditRes.status, 200);
  assert.ok(auditRes.data.items.some((it) => it.detail?.fields?.includes('avatarUrl')), '资料更新审计应包含 avatarUrl');
});

test('界面优化-4：管理后台9列子页签、侧栏设置项、头像编辑UI契约与红线校验', () => {
  const html = readFileSync(join(PROJECT_ROOT, 'web', 'index.html'), 'utf8');
  const appJs = readFileSync(join(PROJECT_ROOT, 'web', 'app.js'), 'utf8');
  const css = readFileSync(join(PROJECT_ROOT, 'web', 'styles.css'), 'utf8');

  for (const id of [
    'id="masthead-account-avatar"',
    'id="account-avatar"',
    'id="profile-avatar-preview"',
    'id="btn-profile-avatar-upload"',
    'id="profile-avatar-file"',
    'id="btn-profile-avatar-reset"',
    'id="profile-avatar-presets"',
    'id="profile-password-section"',
    'data-sidebar-choice="expanded"',
    'data-sidebar-choice="collapsed"'
  ]) {
    assert.ok(html.includes(id), `web/index.html 必须包含 ${id}`);
  }

  assert.match(appJs, /compressAvatarImageFile/);
  assert.match(appJs, /renderAvatarMarkup/);
  assert.match(css, /\.admin-subtabs[\s\S]*?repeat\(9,\s*minmax\(0,\s*1fr\)\)/, '管理后台 9 子页签应在桌面端一行展示');
  assert.equal(/backdrop-filter/i.test(css), false, '禁止引入 backdrop-filter');
  assert.equal(/transition:\s*all\b/i.test(css), false, '禁止使用 transition: all');
});

test('用户头像-5：PUT /api/auth/profile 普通资料头像保存走宽松 apiLimiter，仅修改密码计入严格 authLimiter', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-profile-rl-'));
  const dbPath = join(workDir, 'rl.sqlite');
  const server = createAppServer({
    dbPath,
    runtimeMode: 'web-server',
    rateLimit: { windowMs: 60000, authMax: 2, apiMax: 50 }
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    await new Promise((resolveClose) => server.close(resolveClose));
    server.db.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const reg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'avatar_switcher', password: 'UserPass123', displayName: '换头像测试' }
  });
  assert.equal(reg.status, 200);
  const token = reg.data.token;

  // 连续 4 次更新头像与昵称（超过 authMax=2），全部走 apiLimiter 顺利放行
  for (const preset of ['preset:qian', 'preset:kun', 'preset:cinnabar', 'preset:jade']) {
    const saveRes = await reqJson(baseUrl, '/api/auth/profile', {
      method: 'PUT',
      token,
      body: { displayName: '换头像测试', avatarUrl: preset }
    });
    assert.equal(saveRes.status, 200, `普通改头像不应受 authLimiter(max=2) 拦截: ${preset}`);
  }

  // 修改密码则消耗 authLimiter 配额（注册用掉 1 次，改密第 2 次仍通过，第 3 次触发 429）
  const pwd1 = await reqJson(baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token,
    body: { displayName: '换头像测试', currentPassword: 'UserPass123', newPassword: 'UserPass456' }
  });
  assert.equal(pwd1.status, 200);

  const rawRes = await fetch(`${baseUrl}/api/auth/profile`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: '换头像测试', currentPassword: 'UserPass456', newPassword: 'UserPass789' })
  });
  assert.equal(rawRes.status, 429, '高频改密应触发严格 authLimiter 返回 429');
  assert.ok(Number(rawRes.headers.get('retry-after')) >= 1);
});
