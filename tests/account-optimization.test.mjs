import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveDeviceLabel, validateEmail, validateUsername, verifyPassword } from '../src/auth/auth.mjs';
import { createAppServer } from '../src/server.mjs';

process.env.YIJING_ADMIN_PASSWORD = 'AdminPassword#2026';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const CLI_PATH = join(PROJECT_ROOT, 'src', 'cli.mjs');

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
 * 发送 JSON HTTP 请求并返回状态码、解析体与响应头。
 *
 * @param {string} baseUrl 服务基址
 * @param {string} path 请求路径
 * @param {object} [options] 请求选项
 * @returns {Promise<{ status: number, data: any, headers: Headers }>} 响应结果
 */
async function reqJson(baseUrl, path, { method = 'GET', token, body, headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  const trimmed = text.trim();
  const data = trimmed.startsWith('{') || trimmed.startsWith('[') ? JSON.parse(text) : text;
  return { status: res.status, data, headers: res.headers };
}

/**
 * 启动绑定随机回环端口的应用服务器实例。
 *
 * @param {object} [opts] createAppServer 配置
 * @returns {Promise<{ server: import('node:http').Server, baseUrl: string, close: () => Promise<void> }>} 服务句柄
 */
async function startServer(opts = {}) {
  const server = createAppServer({ dbPath: ':memory:', runtimeMode: 'web-server', rateLimit: false, ...opts });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  let closePromise = null;
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      if (!closePromise) {
        server.closeAllConnections?.();
        closePromise = new Promise((resolveClose) => server.close(() => resolveClose()));
      }
      return closePromise;
    }
  };
}

test('账号优化-1：用户名防撞车/保留字校验、畸形密码哈希安全与设备 UA 解析', () => {
  assert.equal(validateUsername('normal_user_01'), '');
  assert.notEqual(validateUsername('alice@example.com'), '', '用户名禁止包含 @ 防止与邮箱撞车');
  assert.notEqual(validateUsername('local'), '', '禁止注册系统保留用户名 local');
  assert.notEqual(validateUsername('__global_default__'), '', '禁止注册内部保留标识');
  assert.notEqual(validateUsername('a'), '', '用户名过短应拒绝');
  assert.notEqual(validateUsername('bad\nname'), '', '包含控制字符应拒绝');

  assert.equal(validateEmail('user@example.com'), '');
  assert.notEqual(validateEmail('invalid-email'), '');
  assert.notEqual(validateEmail(`${'a'.repeat(250)}@b.com`), '', '超长邮箱应拒绝');

  assert.equal(verifyPassword('Password123', 'scrypt$salt$not-valid-hex-zz'), false, '畸形十六进制哈希不能抛异常');
  assert.equal(verifyPassword('Password123', 'scrypt$salt$'), false);

  assert.equal(
    resolveDeviceLabel('web', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36'),
    'macOS · Chrome'
  );
  assert.equal(
    resolveDeviceLabel('', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/130.0.0.0'),
    'Windows · Edge'
  );
  assert.equal(resolveDeviceLabel('我的书房电脑', 'Mozilla/5.0 Chrome/130'), '我的书房电脑');
});

test('账号优化-2：修复管理员护栏绕过（approve 降权/自身降权/batch approve）与单/批量会话精准治理', async (t) => {
  const app = await startServer();
  t.after(() => app.close());

  const adminLogin = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'AdminPassword#2026' }
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.headers.get('cache-control'), 'no-store');
  const adminToken = adminLogin.data.token;
  const adminId = adminLogin.data.user.id;

  // 1. approve 接口不得绕过最后活跃管理员护栏
  const approveDemote = await reqJson(app.baseUrl, `/api/admin/users/${adminId}/approve`, {
    method: 'POST',
    token: adminToken,
    body: { role: 'user' }
  });
  assert.equal(approveDemote.status, 400, 'approve 接口不能降权唯一活跃管理员或自身');

  // 2. batch-action approve + role:'user' 不得绕过最后活跃管理员护栏
  const batchApproveDemote = await reqJson(app.baseUrl, '/api/admin/users/batch-action', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [adminId], action: 'approve', role: 'user' }
  });
  assert.equal(batchApproveDemote.status, 200);
  assert.equal(batchApproveDemote.data.affectedCount, 0);
  assert.deepEqual(batchApproveDemote.data.skippedIds, [adminId]);

  // 3. 即使新增第二名管理员，PUT 自身降权也必须被拦截
  const secondAdmin = await reqJson(app.baseUrl, '/api/admin/users', {
    method: 'POST',
    token: adminToken,
    body: { username: 'admin_two', password: 'Password123', role: 'admin' }
  });
  assert.equal(secondAdmin.status, 200);

  const selfDemote = await reqJson(app.baseUrl, `/api/admin/users/${adminId}`, {
    method: 'PUT',
    token: adminToken,
    body: { role: 'user' }
  });
  assert.equal(selfDemote.status, 400, '存在多名管理员时也禁止管理员降权当前自身账号');

  // 4. 注册普通用户创建多设备会话，验证单设备精准踢出 + 批量强踢跳过管理员自身 + 上限 20 淘汰
  const reg = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'sess_user', email: 'sess@test.com', password: 'Password123' },
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0 Safari/537.36' }
  });
  assert.equal(reg.status, 200);
  const uid = reg.data.user.id;
  const tok1 = reg.data.token;

  const dev2 = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'sess_user', password: 'Password123', deviceLabel: 'Phone-One' }
  });
  const dev3 = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'sess_user', password: 'Password123', deviceLabel: 'Pad-Two' }
  });
  const tok2 = dev2.data.token;
  const tok3 = dev3.data.token;

  const sessionsBefore = await reqJson(app.baseUrl, '/api/auth/sessions', { token: tok1 });
  assert.equal(sessionsBefore.headers.get('cache-control'), 'no-store');
  assert.equal(sessionsBefore.data.items.length, 3);
  assert.ok(sessionsBefore.data.items.some((s) => s.deviceLabel === 'macOS · Chrome'), '应自动从 UA 解析设备名称');

  // 管理员精准踢出 Phone-One，其他 2 台不受影响
  const phoneSess = sessionsBefore.data.items.find((s) => s.deviceLabel === 'Phone-One');
  const kickOne = await reqJson(app.baseUrl, `/api/admin/users/${uid}/sessions/${phoneSess.id}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(kickOne.status, 200);
  assert.equal(kickOne.data.revoked, true);
  assert.equal((await reqJson(app.baseUrl, '/api/auth/sessions', { token: tok2 })).status, 401);
  assert.equal((await reqJson(app.baseUrl, '/api/auth/sessions', { token: tok3 })).status, 200);

  // 用户吊销自身当前会话时返回 revokedCurrent 并下发清除 Cookie
  const selfSess = sessionsBefore.data.items.find((s) => s.isCurrent);
  const revokeSelf = await reqJson(app.baseUrl, `/api/auth/sessions/${selfSess.id}`, {
    method: 'DELETE',
    token: tok1
  });
  assert.equal(revokeSelf.status, 200);
  assert.equal(revokeSelf.data.revokedCurrent, true);
  assert.match(String(revokeSelf.headers.get('set-cookie') || ''), /Max-Age=0/);

  // 管理员批量强踢会话：跳过操作管理员自身，踢出目标用户剩余会话
  const batchKick = await reqJson(app.baseUrl, '/api/admin/users/batch-action', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [adminId, uid], action: 'revoke_sessions' }
  });
  assert.equal(batchKick.status, 200);
  assert.equal(batchKick.data.affectedCount, 1);
  assert.deepEqual(batchKick.data.skippedIds, [adminId]);
  assert.equal(batchKick.data.revokedSessions, 1);
  assert.equal((await reqJson(app.baseUrl, '/api/auth/sessions', { token: tok3 })).status, 401);
  assert.equal((await reqJson(app.baseUrl, '/api/auth/sessions', { token: adminToken })).status, 200);

  // 单用户超出 20 台活跃会话时自动淘汰最老会话
  const tokens = [];
  for (let i = 0; i < 23; i++) {
    const r = await reqJson(app.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { account: 'sess_user', password: 'Password123', deviceLabel: `Dev-${i}` }
    });
    assert.equal(r.status, 200);
    tokens.push(r.data.token);
  }
  const latestSessions = await reqJson(app.baseUrl, '/api/auth/sessions', { token: tokens[22] });
  assert.equal(latestSessions.data.items.length, 20, '单账号活跃会话上限应自动维持在 20 台');
  assert.equal((await reqJson(app.baseUrl, '/api/auth/sessions', { token: tokens[0] })).status, 401, '最早会话应被自动淘汰');
});

test('账号优化-3：账号维度防爆破锁定、管理员重置解锁、个人安全动态、分页排序与管理员不限邀请配额', async (t) => {
  const app = await startServer({
    rateLimit: { windowMs: 60000, authMax: 50, apiMax: 300, accountLockMax: 3, accountLockWindowMs: 60000 }
  });
  t.after(() => app.close());

  const adminLogin = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'AdminPassword#2026' }
  });
  const adminToken = adminLogin.data.token;

  const reg = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'lock_target', email: 'lock@test.com', password: 'Password123', displayName: '风雷益' }
  });
  assert.equal(reg.status, 200);
  const userId = reg.data.user.id;
  const userToken = reg.data.token;

  // 连续 3 次错密触发账号临时锁定
  for (let i = 0; i < 3; i++) {
    const bad = await reqJson(app.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { account: 'lock_target', password: `WrongPass${i}` }
    });
    assert.equal(bad.status, 401);
  }
  const locked = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'lock_target', password: 'Password123' }
  });
  assert.equal(locked.status, 429);
  assert.equal(locked.data.code, 'ACCOUNT_LOCKED');
  assert.ok(Number(locked.headers.get('retry-after')) >= 1);

  // 管理员重置密码后立即解锁且旧会话被踢
  const reset = await reqJson(app.baseUrl, `/api/admin/users/${userId}`, {
    method: 'PUT',
    token: adminToken,
    body: { resetPassword: 'NewPassword456' }
  });
  assert.equal(reset.status, 200);

  const loginAfterUnlock = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'lock_target', password: 'NewPassword456' }
  });
  assert.equal(loginAfterUnlock.status, 200);
  const newToken = loginAfterUnlock.data.token;

  // 修改资料触发 auth.profile_update 审计并在个人安全动态可见
  const profUpd = await reqJson(app.baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token: newToken,
    body: { displayName: '风雷益·修订', bio: '专研京房纳甲' }
  });
  assert.equal(profUpd.status, 200);

  const secLogs = await reqJson(app.baseUrl, '/api/account/security-logs', { token: newToken });
  assert.equal(secLogs.status, 200);
  assert.equal(secLogs.headers.get('cache-control'), 'no-store');
  const secActions = new Set(secLogs.data.items.map((i) => i.action));
  assert.ok(secActions.has('auth.login_locked'), '个人安全动态应包含临时锁定告警');
  assert.ok(secActions.has('auth.profile_update'), '个人安全动态应包含资料变更记录');
  assert.ok(secActions.has('auth.login'), '个人安全动态应包含登录成功记录');

  // 旧令牌已失效
  assert.equal((await reqJson(app.baseUrl, '/api/account/security-logs', { token: userToken })).status, 401);

  // 分页排序与活跃会话数统计
  const paged = await reqJson(app.baseUrl, '/api/admin/users?sortBy=username_asc&limit=1&offset=0', { token: adminToken });
  assert.equal(paged.status, 200);
  assert.equal(paged.data.items.length, 1);
  assert.equal(paged.data.total, 2);
  assert.equal(paged.data.statusCounts.active, 2);
  assert.equal(typeof paged.data.items[0].activeSessionsCount, 'number');

  // 管理员个人邀请配额不受普通上限限制，并验证邀请码状态汇总统计与限定邮箱编辑
  const adminInvOverview = await reqJson(app.baseUrl, '/api/account/invites', { token: adminToken });
  assert.equal(adminInvOverview.status, 200);
  assert.equal(adminInvOverview.data.unlimited, true);
  assert.equal(adminInvOverview.data.remainingQuota, null);

  const createdInv = await reqJson(app.baseUrl, '/api/admin/invites', {
    method: 'POST',
    token: adminToken,
    body: { count: 1, prefix: 'OPT', maxUses: 2, note: '初版备注' }
  });
  const invId = createdInv.data.invite.id;
  const editedInv = await reqJson(app.baseUrl, `/api/admin/invites/${invId}`, {
    method: 'PUT',
    token: adminToken,
    body: { maxUses: 5, boundEmail: 'bound@test.com', note: '已编辑备注' }
  });
  assert.equal(editedInv.status, 200);
  assert.equal(editedInv.data.invite.maxUses, 5);
  assert.equal(editedInv.data.invite.boundEmail, 'bound@test.com');
  assert.equal(editedInv.data.invite.note, '已编辑备注');

  const invList = await reqJson(app.baseUrl, '/api/admin/invites', { token: adminToken });
  assert.equal(invList.data.statusCounts.active, 1);
  assert.equal(invList.data.statusCounts.total, 1);
});

test('账号优化-4：桌面端连接远端账号后安全代理 /api/auth/me、sessions、invites、security-logs 并阻止跨站访问', async (t) => {
  const cloudApp = await startServer({ runtimeMode: 'cloud-server' });
  const desktopApp = await startServer({ runtimeMode: 'desktop', cloudServerUrl: cloudApp.baseUrl });
  t.after(async () => {
    await desktopApp.close();
    await cloudApp.close();
  });

  // 在云端注册普通账号
  const reg = await reqJson(cloudApp.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'desk_cloud_u', email: 'desk@test.com', password: 'Password123', displayName: '桌面云易友' }
  });
  assert.equal(reg.status, 200);

  // 桌面本地 sidecar 连接远端账号
  const connect = await reqJson(desktopApp.baseUrl, '/api/sync/connect', {
    method: 'POST',
    body: { remoteUrl: cloudApp.baseUrl, mode: 'login', account: 'desk_cloud_u', password: 'Password123' }
  });
  assert.equal(connect.status, 200);
  assert.equal(connect.data.connected, true);

  // 回环同源请求桌面 sidecar，应透明代理获取远端账号概览、设备、邀请与安全动态
  const me = await reqJson(desktopApp.baseUrl, '/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.authenticated, true);
  assert.equal(me.data.user.username, 'desk_cloud_u');
  assert.ok(me.data.stats && typeof me.data.stats.activeSessionsCount === 'number');

  const sessions = await reqJson(desktopApp.baseUrl, '/api/auth/sessions');
  assert.equal(sessions.status, 200);
  assert.ok(sessions.data.items.length >= 1);

  const invites = await reqJson(desktopApp.baseUrl, '/api/account/invites');
  assert.equal(invites.status, 200);
  assert.equal(invites.data.ok, true);

  const logs = await reqJson(desktopApp.baseUrl, '/api/account/security-logs');
  assert.equal(logs.status, 200);
  assert.ok(logs.data.items.length >= 1);

  // 恶意跨站请求绝不允许借本地桌面 sidecar 代理访问远端账号
  const evilSessions = await reqJson(desktopApp.baseUrl, '/api/auth/sessions', {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(evilSessions.status, 401, '跨站请求不得触发桌面远端账号代理');
});

test('账号优化-5：CLI 运维命令闭环（--list-users / --reset-password / --approve-user / --disable-user / --enable-user）与前端契约检查', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-cli-acct-'));
  const dbPath = join(workDir, 'cli-acct.db');
  const app = await startServer({ dbPath });
  let app2 = null;
  t.after(async () => {
    if (app2) await app2.close();
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const adminToken = (await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'AdminPassword#2026' }
  })).data.token;

  await reqJson(app.baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { registrationMode: 'approval' }
  });

  const pendingReg = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'cli_ops_user', email: 'cliops@test.com', password: 'OldPassword1' }
  });
  assert.equal(pendingReg.status, 200);
  assert.equal(pendingReg.data.pendingApproval, true);

  await app.close();

  const listOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, '--db', dbPath, '--list-users', '--format', 'json'], { encoding: 'utf8' }));
  assert.equal(listOut.ok, true);
  assert.ok(listOut.items.some((u) => u.username === 'cli_ops_user' && u.status === 'pending'));

  const apprOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, '--db', dbPath, '--approve-user', 'cli_ops_user', '--note', 'CLI审批通过', '--format', 'json'], { encoding: 'utf8' }));
  assert.equal(apprOut.user.status, 'active');

  const resetOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, '--db', dbPath, '--reset-password', 'cli_ops_user', 'ResetPass999', '--format', 'json'], { encoding: 'utf8' }));
  assert.equal(resetOut.ok, true);
  assert.equal(resetOut.sessionsRevoked, true);

  const disOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, '--db', dbPath, '--disable-user', 'cli_ops_user', '--format', 'json'], { encoding: 'utf8' }));
  assert.equal(disOut.user.status, 'disabled');

  const enOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, '--db', dbPath, '--enable-user', 'cli_ops_user', '--format', 'json'], { encoding: 'utf8' }));
  assert.equal(enOut.user.status, 'active');

  // 确认重启后可以用重置后的新密码登录
  app2 = await startServer({ dbPath });
  const loginNew = await reqJson(app2.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'cli_ops_user', password: 'ResetPass999' }
  });
  assert.equal(loginNew.status, 200);

  // 前端关键 UI 契约与代码风格红线验证
  const html = readFileSync(join(PROJECT_ROOT, 'web', 'index.html'), 'utf8');
  const css = readFileSync(join(PROJECT_ROOT, 'web', 'styles.css'), 'utf8');
  const adminJs = readFileSync(join(PROJECT_ROOT, 'web', 'admin-view.js'), 'utf8');
  const appJs = readFileSync(join(PROJECT_ROOT, 'web', 'app.js'), 'utf8');

  assert.match(html, /id="profile-new-password-confirm"/, '改密表单应提供确认新密码输入框');
  assert.match(html, /id="account-security-logs-list"/, '用户中心应提供近期安全动态面板');
  assert.match(html, /id="admin-user-sort-filter"/, '管理后台应提供用户排序选择');
  assert.match(html, /id="btn-admin-batch-revoke-sessions"/, '管理后台应提供批量强踢会话按钮');
  assert.match(html, /id="admin-set-user-invite-quota"[^>]*max="1000"/, '邀请配额上限应与后端 1000 一致');
  assert.match(adminJs, /admin-user-edit-form/, '管理后台应支持内联编辑用户资料');
  assert.match(adminJs, /btn-admin-user-kick-one-session/, '管理后台应支持单设备精准下线');
  assert.match(adminJs, /admin-invite-edit-form/, '管理后台应支持内联编辑邀请码');
  assert.doesNotMatch(css, /backdrop-filter\s*:/, '样式严禁使用 backdrop-filter');
  assert.doesNotMatch(css, /transition\s*:\s*all\b/, '样式严禁使用 transition: all');
  assert.doesNotMatch(adminJs, /\b(window\.)?(confirm|alert|prompt)\s*\(/, '前端严禁使用原生对话框');
  assert.doesNotMatch(appJs, /\b(window\.)?(confirm|alert|prompt)\s*\(/, '前端严禁使用原生对话框');
});
