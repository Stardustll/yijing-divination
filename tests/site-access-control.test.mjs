import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createAppServer } from '../src/server.mjs';

const execFileAsync = promisify(execFile);

process.env.YIJING_ADMIN_PASSWORD = process.env.YIJING_ADMIN_PASSWORD || 'AdminPassword#2026';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');

/**
 * 删除 SQLite 主库及 WAL/SHM 附属文件。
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
 * 从响应头中提取指定名称的 Cookie 值。
 *
 * @param {Headers} headers HTTP 响应头
 * @param {string} name Cookie 名称
 * @returns {string} 提取到的 Cookie 值，不存在返回空串
 */
function extractSetCookieValue(headers, name) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const raw of list) {
    const firstPart = String(raw || '').split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0 && firstPart.slice(0, eqIdx).trim() === name) {
      return decodeURIComponent(firstPart.slice(eqIdx + 1).trim());
    }
  }
  return '';
}

/**
 * 发送 HTTP 请求并自动解析 JSON 或文本响应体。
 *
 * @param {string} baseUrl 服务基址
 * @param {string} path 请求路径
 * @param {object} [options] 请求选项
 * @returns {Promise<{ status: number, data: any, headers: Headers }>} 响应结果
 */
async function reqJson(baseUrl, path, { method = 'GET', token, accessPassToken, cookie, body, headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (accessPassToken) headers['X-Access-Pass'] = accessPassToken;
  if (cookie) headers.Cookie = cookie;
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
 * 在随机回环端口启动独立测试服务器，并保障关闭后再清理临时文件。
 *
 * @param {import('node:test').TestContext} t Node 测试上下文
 * @param {object} [opts] createAppServer 配置
 * @returns {Promise<{ server: import('node:http').Server, baseUrl: string, close: () => Promise<void> }>} 服务句柄
 */
async function startIsolatedServer(t, opts = {}) {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-access-ctrl-'));
  const dbPath = join(workDir, 'test.sqlite');
  const server = createAppServer({ dbPath, runtimeMode: 'web-server', rateLimit: false, ...opts });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await new Promise((resolveClose) => server.close(resolveClose));
    server.db.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  t.after(close);
  return { server, baseUrl, close };
}

/**
 * 使用默认管理员凭证登录并返回 Bearer Token。
 *
 * @param {string} baseUrl 服务基址
 * @returns {Promise<string>} 管理员会话 Token
 */
async function loginAdmin(baseUrl) {
  const username = String(process.env.YIJING_ADMIN_USERNAME || 'admin').trim() || 'admin';
  const password = String(process.env.YIJING_ADMIN_PASSWORD || '').trim();
  const res = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: username, password }
  });
  assert.equal(res.status, 200, `管理员登录失败: ${JSON.stringify(res.data)}`);
  return res.data.token;
}

test('访问门禁-1：默认保持开放向后兼容，开启强制登录后拦截全部受保护路由并仅允许登录后放行', async (t) => {
  const app = await startIsolatedServer(t);
  const adminToken = await loginAdmin(app.baseUrl);

  // 1. 默认关闭强制登录与访问码开关
  const defMeta = await reqJson(app.baseUrl, '/api/meta');
  assert.equal(defMeta.status, 200);
  assert.equal(defMeta.data.accessRequired, false);
  assert.equal(defMeta.data.policy.requireLoginToAccess, false);
  assert.equal(defMeta.data.policy.allowAccessCode, false);
  assert.equal(defMeta.data.policy.accessCodeSessionHours, 24);
  assert.ok(Array.isArray(defMeta.data.hexagramsSummary) && defMeta.data.hexagramsSummary.length === 64);

  // 2. 管理员开启「必须登录才能访问网站」（未开启访问码）
  const putRes = await reqJson(app.baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { requireLoginToAccess: true, allowAccessCode: false, accessCodeSessionHours: 12 }
  });
  assert.equal(putRes.status, 200);
  assert.equal(putRes.data.policy.requireLoginToAccess, true);
  assert.equal(putRes.data.policy.allowAccessCode, false);
  assert.equal(putRes.data.policy.accessCodeSessionHours, 12);

  // 3. 匿名访问 /api/meta 返回精简门禁态且不泄露题库与策略详情
  const gatedMeta = await reqJson(app.baseUrl, '/api/meta');
  assert.equal(gatedMeta.status, 200);
  assert.equal(gatedMeta.data.accessRequired, true);
  assert.equal(gatedMeta.data.hexagramsSummary, undefined);
  assert.equal(gatedMeta.data.activeStrategy, undefined);
  assert.equal(gatedMeta.data.announcements, undefined);
  assert.equal(gatedMeta.data.aiStatus, undefined);
  assert.equal(gatedMeta.data.policy.requireLoginToAccess, true);

  // 4. 匿名访问业务接口与静态数据均被拦截返回 401 LOGIN_REQUIRED
  for (const [method, path, body] of [
    ['POST', '/api/divine', { mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8] }],
    ['GET', '/api/readings'],
    ['GET', '/api/announcements'],
    ['GET', '/api/hexagram/1'],
    ['GET', '/data/hexagrams.json']
  ]) {
    const blocked = await reqJson(app.baseUrl, path, { method, body });
    assert.equal(blocked.status, 401, `${method} ${path} 应返回 401`);
    assert.equal(blocked.data.code, 'LOGIN_REQUIRED');
    assert.equal(blocked.data.allowAccessCode, false);
  }

  // 5. 探针、策略接口与前端静态外壳仍可正常访问
  const healthRes = await reqJson(app.baseUrl, '/api/health');
  assert.equal(healthRes.status, 200);
  const policyRes = await reqJson(app.baseUrl, '/api/auth/policy');
  assert.equal(policyRes.status, 200);
  const indexRes = await reqJson(app.baseUrl, '/');
  assert.equal(indexRes.status, 200);
  assert.match(String(indexRes.data), /id="site-access-gate"/);

  // 6. 普通用户注册并登录后全面放行
  const regRes = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'member_alpha', password: 'UserPass123', displayName: '甲易友' }
  });
  assert.equal(regRes.status, 200);
  const memberToken = regRes.data.token;

  const unlockedMeta = await reqJson(app.baseUrl, '/api/meta', { token: memberToken });
  assert.equal(unlockedMeta.status, 200);
  assert.equal(unlockedMeta.data.accessRequired, false);
  assert.equal(unlockedMeta.data.hexagramsSummary.length, 64);

  const dataRes = await reqJson(app.baseUrl, '/data/hexagrams.json', { token: memberToken });
  assert.equal(dataRes.status, 200);
  const divRes = await reqJson(app.baseUrl, '/api/divine', {
    method: 'POST',
    token: memberToken,
    body: { mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], question: '登录后占测' }
  });
  assert.equal(divRes.status, 200);
  assert.equal(divRes.data.saved, true);
});

test('访问门禁-2：限次访问码原子扣次防超发、guest 租户隔离、调次恢复、吊销踢出与审计日志闭环', async (t) => {
  const app = await startIsolatedServer(t);
  const adminToken = await loginAdmin(app.baseUrl);

  // 1. 开启门禁并允许访问码
  await reqJson(app.baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { requireLoginToAccess: true, allowAccessCode: true, accessCodeSessionHours: 12 }
  });

  // 2. 签发允许访问 2 次的访问码
  const createRes = await reqJson(app.baseUrl, '/api/admin/access-codes', {
    method: 'POST',
    token: adminToken,
    body: { count: 1, prefix: 'VIP', maxUses: 2, expiresInDays: 7, sessionHours: 8, note: '体验试用' }
  });
  assert.equal(createRes.status, 200);
  const ac = createRes.data.accessCode;
  assert.ok(ac.code.startsWith('VIP-'));
  assert.equal(ac.maxUses, 2);
  assert.equal(ac.usedCount, 0);
  assert.equal(ac.remainingUses, 2);
  assert.equal(ac.sessionHours, 8);

  // 3. 并发 3 次核销同一访问码：严格仅 2 次成功，第 3 次返回 403 ACCESS_CODE_EXHAUSTED
  const redeemResults = await Promise.all([
    reqJson(app.baseUrl, '/api/auth/access-code/redeem', { method: 'POST', body: { code: ac.code } }),
    reqJson(app.baseUrl, '/api/auth/access-code/redeem', { method: 'POST', body: { code: ac.code } }),
    reqJson(app.baseUrl, '/api/auth/access-code/redeem', { method: 'POST', body: { code: ac.code } })
  ]);
  const succeeded = redeemResults.filter((r) => r.status === 200);
  const exhausted = redeemResults.filter((r) => r.status === 403);
  assert.equal(succeeded.length, 2, '并发核销不得突破 maxUses=2 上限');
  assert.equal(exhausted.length, 1);
  assert.equal(exhausted[0].data.code, 'ACCESS_CODE_EXHAUSTED');

  const passCookieA = extractSetCookieValue(succeeded[0].headers, 'yijing_access_pass');
  const passTokenB = succeeded[1].data.passToken;
  assert.ok(passCookieA && passTokenB && passCookieA !== passTokenB);

  // 4. 两位持码访客互相隔离、均与 local 隔离，且禁止访问管理员与个人账号路由
  const guestDivA = await reqJson(app.baseUrl, '/api/divine', {
    method: 'POST',
    cookie: `yijing_access_pass=${passCookieA}`,
    body: { mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], question: '访客A私密卦' }
  });
  assert.equal(guestDivA.status, 200);
  assert.equal(guestDivA.data.saved, true);

  const guestListA = await reqJson(app.baseUrl, '/api/readings', {
    cookie: `yijing_access_pass=${passCookieA}`
  });
  assert.equal(guestListA.status, 200);
  assert.equal(guestListA.data.items.length, 1);
  assert.equal(guestListA.data.items[0].question, '访客A私密卦');

  const guestListB = await reqJson(app.baseUrl, '/api/readings', {
    accessPassToken: passTokenB
  });
  assert.equal(guestListB.status, 200);
  assert.equal(guestListB.data.items.length, 0, '访客B不得读取访客A的卦录');

  const guestHitAdmin = await reqJson(app.baseUrl, '/api/admin/overview', {
    cookie: `yijing_access_pass=${passCookieA}`
  });
  assert.equal(guestHitAdmin.status, 401);
  const guestHitAccount = await reqJson(app.baseUrl, '/api/account/invites', {
    accessPassToken: passTokenB
  });
  assert.equal(guestHitAccount.status, 401);

  // 5. 管理员上调访问次数 maxUses -> 3 后，访问码重新激活并可核销第 3 次
  const bumpRes = await reqJson(app.baseUrl, `/api/admin/access-codes/${ac.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: { maxUses: 3 }
  });
  assert.equal(bumpRes.status, 200);
  assert.equal(bumpRes.data.accessCode.effectiveStatus, 'active');
  assert.equal(bumpRes.data.accessCode.remainingUses, 1);

  const thirdRedeem = await reqJson(app.baseUrl, '/api/auth/access-code/redeem', {
    method: 'POST',
    body: { code: ac.code }
  });
  assert.equal(thirdRedeem.status, 200);
  const passTokenC = thirdRedeem.data.passToken;

  // 6. 管理员吊销访问码后，所有已核销通行会话立即被踢下线
  const revokeRes = await reqJson(app.baseUrl, `/api/admin/access-codes/${ac.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: { status: 'revoked' }
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.data.accessCode.status, 'revoked');

  const kickedMeta = await reqJson(app.baseUrl, '/api/meta', {
    cookie: `yijing_access_pass=${passCookieA}`
  });
  assert.equal(kickedMeta.status, 200);
  assert.equal(kickedMeta.data.accessRequired, true);
  assert.equal(kickedMeta.data.accessPass, null);

  const kickedApi = await reqJson(app.baseUrl, '/api/readings', { accessPassToken: passTokenB });
  assert.equal(kickedApi.status, 401);
  assert.equal(kickedApi.data.code, 'LOGIN_REQUIRED');
  const kickedApiC = await reqJson(app.baseUrl, '/api/readings', { accessPassToken: passTokenC });
  assert.equal(kickedApiC.status, 401);

  // 7. 恢复访问码与登出、关闭总开关即时失效校验
  await reqJson(app.baseUrl, `/api/admin/access-codes/${ac.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: { status: 'active', maxUses: 5 }
  });
  const fourth = await reqJson(app.baseUrl, '/api/auth/access-code/redeem', {
    method: 'POST',
    body: { code: ac.code }
  });
  assert.equal(fourth.status, 200);
  const passTokenD = fourth.data.passToken;

  // 关闭总开关 allowAccessCode=false -> 现存访问通行证立即失效
  await reqJson(app.baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { allowAccessCode: false }
  });
  const blockedWhenOff = await reqJson(app.baseUrl, '/api/readings', { accessPassToken: passTokenD });
  assert.equal(blockedWhenOff.status, 401);
  assert.equal(blockedWhenOff.data.code, 'LOGIN_REQUIRED');

  // 重新开启总开关后，访客显式退出访问码清除会话 Cookie
  await reqJson(app.baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { allowAccessCode: true }
  });
  const logoutAc = await reqJson(app.baseUrl, '/api/auth/access-code/logout', {
    method: 'POST',
    accessPassToken: passTokenD
  });
  assert.equal(logoutAc.status, 200);
  assert.match(logoutAc.headers.get('set-cookie') || '', /yijing_access_pass=;.*Max-Age=0/);
  const afterLogout = await reqJson(app.baseUrl, '/api/readings', { accessPassToken: passTokenD });
  assert.equal(afterLogout.status, 401);

  // 8. 管理员删除访问码并核对全链路审计日志
  const delRes = await reqJson(app.baseUrl, `/api/admin/access-codes/${ac.id}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(delRes.status, 200);

  const auditRes = await reqJson(app.baseUrl, '/api/admin/audit-logs?limit=50', { token: adminToken });
  assert.equal(auditRes.status, 200);
  const actions = new Set(auditRes.data.items.map((x) => x.action));
  for (const act of [
    'access_code.create',
    'auth.access_code_redeem',
    'access_code.update',
    'access_code.revoke',
    'auth.access_code_logout',
    'access_code.delete'
  ]) {
    assert.ok(actions.has(act), `审计日志应记录动作 ${act}`);
  }
});

test('访问门禁-3：cloud-server 模式下访问码访客可完整排盘/读写隔离卦簿/导出 HTML，仍受管理员红线隔离', async (t) => {
  const app = await startIsolatedServer(t, { runtimeMode: 'cloud-server' });
  const adminToken = await loginAdmin(app.baseUrl);

  await reqJson(app.baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { requireLoginToAccess: true, allowAccessCode: true }
  });
  const acRes = await reqJson(app.baseUrl, '/api/admin/access-codes', {
    method: 'POST',
    token: adminToken,
    body: { maxUses: 1, note: '云端模式访客码' }
  });
  const ac = acRes.data.accessCode;
  const redeemRes = await reqJson(app.baseUrl, '/api/auth/access-code/redeem', {
    method: 'POST',
    body: { code: ac.code }
  });
  assert.equal(redeemRes.status, 200);
  const passToken = redeemRes.data.passToken;

  const divRes = await reqJson(app.baseUrl, '/api/divine', {
    method: 'POST',
    accessPassToken: passToken,
    body: { mode: 'meihua', method: 'numbers', numbers: [3, 5, 2], question: '云端访客梅花卦' }
  });
  assert.equal(divRes.status, 200);
  assert.equal(divRes.data.saved, true);

  const exportRes = await reqJson(app.baseUrl, '/api/export-html', {
    method: 'POST',
    accessPassToken: passToken,
    body: { chartId: divRes.data.chartId }
  });
  assert.equal(exportRes.status, 200);
  assert.match(String(exportRes.data), /云端访客梅花卦/);

  const adminRes = await reqJson(app.baseUrl, '/api/admin/settings', { accessPassToken: passToken });
  assert.equal(adminRes.status, 401);
});

test('访问门禁-4：前端门禁页、访问码管理界面契约与样式红线校验', () => {
  const html = readFileSync(join(PROJECT_ROOT, 'web', 'index.html'), 'utf8');
  const appJs = readFileSync(join(PROJECT_ROOT, 'web', 'app.js'), 'utf8');
  const adminJs = readFileSync(join(PROJECT_ROOT, 'web', 'admin-view.js'), 'utf8');
  const css = readFileSync(join(PROJECT_ROOT, 'web', 'styles.css'), 'utf8');
  const swJs = readFileSync(join(PROJECT_ROOT, 'web', 'sw.js'), 'utf8');
  const localStoreJs = readFileSync(join(PROJECT_ROOT, 'web', 'local-store.js'), 'utf8');

  for (const id of [
    'id="site-access-gate"',
    'id="gate-login-form"',
    'id="gate-register-form"',
    'id="gate-access-form"',
    'id="gate-access-code-input"',
    'id="account-access-pass-card"',
    'id="btn-access-pass-logout"',
    'id="admin-set-require-login"',
    'id="admin-set-allow-access-code"',
    'id="admin-set-access-session-hours"',
    'data-admin-tab="access-codes"',
    'id="admin-panel-access-codes"',
    'id="admin-access-code-create-form"',
    'id="admin-ac-max-uses"',
    'id="admin-access-codes-list"'
  ]) {
    assert.ok(html.includes(id), `web/index.html 必须包含 ${id}`);
  }

  assert.match(appJs, /openSiteAccessGate\(/);
  assert.match(appJs, /handleGateAccessCodeSubmit/);
  assert.match(appJs, /code === 'LOGIN_REQUIRED'/);
  assert.match(appJs, /clearProtectedSwCache/);
  assert.match(appJs, /headers\['X-Access-Pass'\]/);
  assert.match(appJs, /export async function handleGateLoginSubmit[\s\S]*?\/api\/sync\/connect/);
  assert.match(appJs, /export async function handleProfileUpdate[\s\S]*?adminCtrl\.loadAdminUsers/);
  assert.match(localStoreJs, /accessPassToken/);
  assert.match(adminJs, /\/api\/admin\/access-codes/);
  assert.match(adminJs, /requireLoginToAccess/);
  assert.match(adminJs, /allowAccessCode/);

  const staticBlockMatch = swJs.match(/const STATIC_ASSETS = \[([\s\S]*?)\];/);
  assert.ok(staticBlockMatch, 'web/sw.js 应定义 STATIC_ASSETS');
  assert.equal(/\.\/data\//.test(staticBlockMatch[1]), false, 'STATIC_ASSETS 不得强制预缓存受门禁保护的 ./data/*.json');
  assert.match(swJs, /CLEAR_PROTECTED_CACHE/);

  assert.equal(/backdrop-filter/i.test(css), false, '禁止引入 backdrop-filter');
  assert.equal(/transition:\s*all\b/i.test(css), false, '禁止使用 transition: all');
});

test('访问门禁-5：guest_acs 临时数据不污染后台统计与备份，退出/吊销/删除/过期清理自动净空且全站备份含 accessCodes', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-guest-hygiene-'));
  const dbPath = join(workDir, 'hygiene.sqlite');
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

  const adminToken = await loginAdmin(baseUrl);
  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { requireLoginToAccess: true, allowAccessCode: true }
  });

  // 注册用户写一条正式卦例作为参照基线
  const regRes = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'real_member', password: 'UserPass123', displayName: '正式会员' }
  });
  assert.equal(regRes.status, 200);
  const memberDiv = await reqJson(baseUrl, '/api/divine', {
    method: 'POST',
    token: regRes.data.token,
    body: { mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], question: '正式会员主盘' }
  });
  assert.equal(memberDiv.status, 200);

  // 签发访问码并核销两个访客会话，各排一卦
  const acRes = await reqJson(baseUrl, '/api/admin/access-codes', {
    method: 'POST',
    token: adminToken,
    body: { maxUses: 5, note: '卫生测试码' }
  });
  const ac = acRes.data.accessCode;
  const r1 = await reqJson(baseUrl, '/api/auth/access-code/redeem', { method: 'POST', body: { code: ac.code } });
  const r2 = await reqJson(baseUrl, '/api/auth/access-code/redeem', { method: 'POST', body: { code: ac.code } });
  const passA = r1.data.passToken;
  const passB = r2.data.passToken;
  const ownerA = `guest_${r1.data.accessPass.id}`;
  const ownerB = `guest_${r2.data.accessPass.id}`;

  const divA = await reqJson(baseUrl, '/api/divine', {
    method: 'POST',
    accessPassToken: passA,
    body: { mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], question: '临时访客A卦例' }
  });
  const divB = await reqJson(baseUrl, '/api/divine', {
    method: 'POST',
    accessPassToken: passB,
    body: { mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], question: '临时访客B卦例' }
  });
  assert.equal(divA.status, 200);
  assert.equal(divB.status, 200);

  // 1. 后台概览、数据稽核、全站备份均不混入 guest_acs_* 数据，且备份包含 accessCodes
  const ovRes = await reqJson(baseUrl, '/api/admin/overview', { token: adminToken });
  assert.equal(ovRes.status, 200);
  assert.equal(ovRes.data.totalReadings, 1, '概览 totalReadings 不应计入临时访客卦例');

  const listRes = await reqJson(baseUrl, '/api/admin/readings', { token: adminToken });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.data.items.length, 1);
  assert.equal(listRes.data.items[0].question, '正式会员主盘');

  const backupRes = await reqJson(baseUrl, '/api/admin/backup', { token: adminToken });
  assert.equal(backupRes.status, 200);
  assert.equal(backupRes.data.readings.length, 1);
  assert.ok(Array.isArray(backupRes.data.accessCodes) && backupRes.data.accessCodes.some((item) => item.id === ac.id));

  // 2. 访客 A 主动退出 -> 仅 ownerA 数据清零，ownerB 仍保留
  await reqJson(baseUrl, '/api/auth/access-code/logout', { method: 'POST', accessPassToken: passA });
  const rawCheck = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(Number(rawCheck.prepare('SELECT COUNT(*) AS c FROM readings WHERE owner_id = ?').get(ownerA).c), 0);
    assert.equal(Number(rawCheck.prepare('SELECT COUNT(*) AS c FROM strategy_profiles WHERE owner_id = ?').get(ownerA).c), 0);
    assert.equal(Number(rawCheck.prepare('SELECT COUNT(*) AS c FROM readings WHERE owner_id = ?').get(ownerB).c), 1);
  } finally {
    rawCheck.close();
  }

  // 3. 管理员吊销访问码 -> ownerB 连同其策略与卦例立即清除
  await reqJson(baseUrl, `/api/admin/access-codes/${ac.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: { status: 'revoked' }
  });
  const afterRevoke = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(Number(afterRevoke.prepare('SELECT COUNT(*) AS c FROM readings WHERE owner_id = ?').get(ownerB).c), 0);
    assert.equal(Number(afterRevoke.prepare('SELECT COUNT(*) AS c FROM strategy_profiles WHERE owner_id = ?').get(ownerB).c), 0);
  } finally {
    afterRevoke.close();
  }

  // 4. 构造过期会话 + 孤儿 guest_acs_orphan 数据，purgeExpiredSessions 一并扫净且不伤及正式会员数据
  await reqJson(baseUrl, `/api/admin/access-codes/${ac.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: { status: 'active' }
  });
  const r3 = await reqJson(baseUrl, '/api/auth/access-code/redeem', { method: 'POST', body: { code: ac.code } });
  const passC = r3.data.passToken;
  const ownerC = `guest_${r3.data.accessPass.id}`;
  await reqJson(baseUrl, '/api/divine', {
    method: 'POST',
    accessPassToken: passC,
    body: { mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], question: '将过期访客C卦例' }
  });
  server.db.forOwner('guest_acs_orphan').saveReading({
    chartId: 'chart_orphan_guest_001',
    mode: 'liuyao',
    method: 'manual',
    question: '历史孤儿访客卦例',
    hexagrams: { ben: { name: '乾为天' }, bian: { name: '乾为天' } }
  });
  const directEdit = new DatabaseSync(dbPath);
  try {
    directEdit.prepare('UPDATE access_code_sessions SET expires_at = ? WHERE id = ?')
      .run('2020-01-01T00:00:00.000Z', r3.data.accessPass.id);
  } finally {
    directEdit.close();
  }
  const purged = server.db.purgeExpiredSessions();
  assert.ok(purged >= 1);

  const afterPurge = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(Number(afterPurge.prepare("SELECT COUNT(*) AS c FROM readings WHERE owner_id LIKE 'guest_acs_%'").get().c), 0);
    assert.equal(Number(afterPurge.prepare("SELECT COUNT(*) AS c FROM strategy_profiles WHERE owner_id LIKE 'guest_acs_%'").get().c), 0);
    assert.equal(Number(afterPurge.prepare('SELECT COUNT(*) AS c FROM readings WHERE owner_id = ?').get(ownerC).c), 0);
    assert.equal(Number(afterPurge.prepare('SELECT COUNT(*) AS c FROM readings WHERE owner_id = ?').get(regRes.data.user.id).c), 1, '正式用户数据绝不受影响');
  } finally {
    afterPurge.close();
  }
});

test('访问门禁-6：CLI 门禁应急开关与访问码签发/列表/吊销命令闭环', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-cli-access-'));
  const dbPath = join(workDir, 'cli.sqlite');
  t.after(() => {
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const cliPath = join(PROJECT_ROOT, 'src', 'cli.mjs');
  const runCli = async (args) => {
    const { stdout } = await execFileAsync(process.execPath, [cliPath, '--db', dbPath, '--format', 'json', ...args]);
    return JSON.parse(stdout);
  };

  const setRes = await runCli([
    '--set-access-policy',
    '--require-login', 'on',
    '--allow-access-code', 'on',
    '--session-hours', '48'
  ]);
  assert.equal(setRes.ok, true);
  assert.equal(setRes.policy.requireLoginToAccess, true);
  assert.equal(setRes.policy.allowAccessCode, true);
  assert.equal(setRes.policy.accessCodeSessionHours, 48);

  const createRes = await runCli([
    '--create-access-code', '1',
    '--prefix', 'OPS',
    '--max-uses', '3',
    '--expires-days', '5',
    '--note', 'CLI运维码'
  ]);
  assert.equal(createRes.ok, true);
  assert.ok(createRes.accessCode.code.startsWith('OPS-'));
  assert.equal(createRes.accessCode.maxUses, 3);

  const listRes = await runCli(['--list-access-codes', '--search', 'OPS']);
  assert.equal(listRes.ok, true);
  assert.equal(listRes.items.length, 1);

  const revokeRes = await runCli(['--revoke-access-code', createRes.accessCode.code]);
  assert.equal(revokeRes.ok, true);
  assert.equal(revokeRes.accessCode.status, 'revoked');

  const disableRes = await runCli(['--disable-login-gate']);
  assert.equal(disableRes.ok, true);
  assert.equal(disableRes.policy.requireLoginToAccess, false);
});
