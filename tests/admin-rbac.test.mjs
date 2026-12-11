import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../src/server.mjs';
process.env.YIJING_ADMIN_PASSWORD = 'admin123456';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const WORKSPACE_TEMP_PARENT = resolve(PROJECT_ROOT, '..', 'temp');
const CLI_PATH = join(PROJECT_ROOT, 'src', 'cli.mjs');

/**
 * 创建测试专属隔离临时目录（优先落在工作区 temp/verifier-p8，CI 无上层 temp 时回退系统临时目录）。
 *
 * @param {string} prefix 目录前缀
 * @returns {string} 新建隔离临时目录绝对路径
 */
function createIsolatedTempDir(prefix) {
  const baseDir = existsSync(WORKSPACE_TEMP_PARENT)
    ? join(WORKSPACE_TEMP_PARENT, 'verifier-p8')
    : tmpdir();
  mkdirSync(baseDir, { recursive: true });
  return mkdtempSync(join(baseDir, `${prefix}-`));
}

/**
 * 清理 SQLite 主库及 WAL/SHM 附属文件。
 *
 * @param {string} dbPath 数据库绝对路径
 */
function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`;
    if (existsSync(file)) rmSync(file, { force: true });
  }
}

/**
 * 发送 JSON HTTP 请求并返回状态码、解析后的响应体与响应头。
 *
 * @param {string} baseUrl 服务基础 URL
 * @param {string} path 路由路径
 * @param {object} [options] 请求选项
 * @param {string} [options.method='GET'] HTTP 方法
 * @param {string} [options.token] 可选 Bearer Token
 * @param {object} [options.body] 可选 JSON 请求体
 * @returns {Promise<{ status: number, data: any, headers: Headers }>} 响应结构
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
  const data = text.trim().startsWith('{') || text.trim().startsWith('[') ? JSON.parse(text) : text;
  return { status: res.status, data, headers: res.headers };
}

/**
 * 启动绑定随机空闲端口的独立应用服务器并返回基础 URL 与关闭句柄。
 *
 * @param {{ dbPath: string, runtimeMode?: 'web-server'|'local-app'|'cloud-server' }} options 服务配置
 * @returns {Promise<{ server: import('node:http').Server, baseUrl: string, port: number, close: () => Promise<void> }>} 运行句柄
 */
async function startEphemeralServer({ dbPath, runtimeMode = 'web-server' }) {
  const server = createAppServer({ dbPath, runtimeMode });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose()))
  };
}

test('门禁2A：管理员 RBAC 权限红线、禁用即时失效与最后活跃管理员保护', async (t) => {
  const workDir = createIsolatedTempDir('admin-rbac');
  const dbPath = join(workDir, 'admin-rbac.db');
  const app = await startEphemeralServer({ dbPath, runtimeMode: 'web-server' });
  const { baseUrl } = app;
  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 1. 未登录访问 /api/admin/* 全部严格返回 401
  const adminEndpoints = [
    { method: 'GET', path: '/api/admin/overview' },
    { method: 'GET', path: '/api/admin/users' },
    { method: 'POST', path: '/api/admin/users', body: { username: 'unauth', password: 'password123' } },
    { method: 'GET', path: '/api/admin/readings' },
    { method: 'GET', path: '/api/admin/strategy/optimizations' },
    { method: 'POST', path: '/api/admin/strategy/optimize', body: { targetScope: 'global_default' } }
  ];
  for (const ep of adminEndpoints) {
    const res = await requestJson(baseUrl, ep.path, { method: ep.method, body: ep.body });
    assert.equal(res.status, 401, `未登录访问 ${ep.method} ${ep.path} 必须返回 401`);
  }

  // 2. 默认管理员账号自动引导生效
  const adminLogin = await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.data.user.username, 'admin');
  assert.equal(adminLogin.data.user.role, 'admin');
  assert.equal(adminLogin.data.user.status, 'active');
  const adminToken = adminLogin.data.token;
  const adminId = adminLogin.data.user.id;

  const adminMe = await requestJson(baseUrl, '/api/auth/me', { token: adminToken });
  assert.equal(adminMe.status, 200);
  assert.equal(adminMe.data.user.role, 'admin');
  assert.equal(adminMe.data.user.status, 'active');

  const adminMeta = await requestJson(baseUrl, '/api/meta', { token: adminToken });
  assert.equal(adminMeta.status, 200);
  assert.equal(adminMeta.data.auth.authenticated, true);
  assert.equal(adminMeta.data.auth.user.role, 'admin');
  assert.equal(adminMeta.data.auth.user.status, 'active');

  // 3. 普通用户注册并访问所有 /api/admin/* 严格返回 403
  const regUser = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'normal_u1', email: 'u1@example.test', password: 'UserPass123', displayName: '普通卦友' }
  });
  assert.equal(regUser.status, 200);
  assert.equal(regUser.data.user.role, 'user');
  assert.equal(regUser.data.user.status, 'active');
  const userToken = regUser.data.token;
  const userId = regUser.data.user.id;

  for (const ep of adminEndpoints) {
    const res = await requestJson(baseUrl, ep.path, { method: ep.method, token: userToken, body: ep.body });
    assert.equal(res.status, 403, `普通用户访问 ${ep.method} ${ep.path} 必须返回 403`);
  }

  // 4. 禁用账号：已有 Session 立即失效，重新登录返回 403
  const disableRes = await requestJson(baseUrl, `/api/admin/users/${userId}`, {
    method: 'PUT',
    token: adminToken,
    body: { status: 'disabled' }
  });
  assert.equal(disableRes.status, 200);
  assert.equal(disableRes.data.user.status, 'disabled');

  const staleMe = await requestJson(baseUrl, '/api/auth/me', { token: userToken });
  assert.equal(staleMe.status, 200);
  assert.equal(staleMe.data.authenticated, false, '禁用用户已有 Session 必须立即失效');

  const disabledLogin = await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'normal_u1', password: 'UserPass123' }
  });
  assert.equal(disabledLogin.status, 403, '已禁用账号重新登录必须返回 403');

  // 恢复启用后允许再次登录
  const enableRes = await requestJson(baseUrl, `/api/admin/users/${userId}`, {
    method: 'PUT',
    token: adminToken,
    body: { status: 'active' }
  });
  assert.equal(enableRes.status, 200);
  const reLogin = await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'normal_u1', password: 'UserPass123' }
  });
  assert.equal(reLogin.status, 200);

  // 5. 最后一个活跃管理员保护：禁止降权、禁用、删除自己
  const demoteLast = await requestJson(baseUrl, `/api/admin/users/${adminId}`, {
    method: 'PUT',
    token: adminToken,
    body: { role: 'user' }
  });
  assert.equal(demoteLast.status, 400, '不可降权最后一个活跃管理员');

  const disableLast = await requestJson(baseUrl, `/api/admin/users/${adminId}`, {
    method: 'PUT',
    token: adminToken,
    body: { status: 'disabled' }
  });
  assert.equal(disableLast.status, 400, '不可禁用最后一个活跃管理员');

  const deleteSelf = await requestJson(baseUrl, `/api/admin/users/${adminId}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(deleteSelf.status, 400, '管理员不可删除自己');

  // 新增第二个管理员后仍不可删除或禁用自己，但可正常降权/删除第二个管理员
  const createAdmin2 = await requestJson(baseUrl, '/api/admin/users', {
    method: 'POST',
    token: adminToken,
    body: { username: 'admin_backup', password: 'BackupPass123', displayName: '备岗管理员', role: 'admin' }
  });
  assert.equal(createAdmin2.status, 200);
  const admin2Id = createAdmin2.data.user.id;

  const deleteSelfWith2Admins = await requestJson(baseUrl, `/api/admin/users/${adminId}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(deleteSelfWith2Admins.status, 400, '即使存在多个管理员，也不可删除自己');

  const demoteAdmin2 = await requestJson(baseUrl, `/api/admin/users/${admin2Id}`, {
    method: 'PUT',
    token: adminToken,
    body: { role: 'user' }
  });
  assert.equal(demoteAdmin2.status, 200);
  assert.equal(demoteAdmin2.data.user.role, 'user');
});

test('门禁2B：管理员用户与卦录全套 CRUD 及 CLI 运维指令闭环', async (t) => {
  const workDir = createIsolatedTempDir('admin-crud');
  const dbPath = join(workDir, 'admin-crud.db');
  const app = await startEphemeralServer({ dbPath, runtimeMode: 'web-server' });
  const { baseUrl } = app;
  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const adminToken = (await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  })).data.token;

  // 1. 管理员新建用户并重置密码验证
  const createdRes = await requestJson(baseUrl, '/api/admin/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'member_crud',
      email: 'crud@example.test',
      password: 'InitPassword1',
      displayName: '易友甲',
      role: 'user'
    }
  });
  assert.equal(createdRes.status, 200);
  const memberId = createdRes.data.user.id;

  const resetPwdRes = await requestJson(baseUrl, `/api/admin/users/${memberId}`, {
    method: 'PUT',
    token: adminToken,
    body: { displayName: '易友甲改名', resetPassword: 'NewPassword9' }
  });
  assert.equal(resetPwdRes.status, 200);
  assert.equal(resetPwdRes.data.user.displayName, '易友甲改名');

  const memberLogin = await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'member_crud', password: 'NewPassword9' }
  });
  assert.equal(memberLogin.status, 200);
  const memberToken = memberLogin.data.token;

  // 2. 用户起卦入库，管理员查看列表/详情/修改验卦/删除卦录
  const cast1 = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    token: memberToken,
    body: {
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 7, 6, 8],
      question: '测下月项目回款进度',
      datetime: '2026-08-10T10:30:00+08:00'
    }
  });
  assert.equal(cast1.status, 200);
  const chart1Id = cast1.data.chartId;

  const cast2 = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    token: memberToken,
    body: {
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 5, 2],
      question: '测外出洽谈顺逆',
      datetime: '2026-08-11T14:20:00+08:00'
    }
  });
  assert.equal(cast2.status, 200);
  const chart2Id = cast2.data.chartId;

  const overview = await requestJson(baseUrl, '/api/admin/overview', { token: adminToken });
  assert.equal(overview.status, 200);
  assert.ok(overview.data.totalUsers >= 2);
  assert.ok(overview.data.totalReadings >= 2);

  const usersList = await requestJson(baseUrl, '/api/admin/users?search=member_crud', { token: adminToken });
  assert.equal(usersList.status, 200);
  assert.equal(usersList.data.total, 1);
  assert.equal(usersList.data.items[0].readingsCount, 2);

  const userData = await requestJson(baseUrl, `/api/admin/users/${memberId}/data`, { token: adminToken });
  assert.equal(userData.status, 200);
  assert.equal(userData.data.readingsTotal, 2);
  assert.equal(userData.data.activeStrategy.version, 1);

  const adminReadings = await requestJson(baseUrl, `/api/admin/readings?userIds=${memberId}`, { token: adminToken });
  assert.equal(adminReadings.status, 200);
  assert.equal(adminReadings.data.total, 2);

  // 管理员修改指定用户验卦记录
  const adminVerify = await requestJson(baseUrl, `/api/admin/readings/${chart1Id}/verify`, {
    method: 'PUT',
    token: adminToken,
    body: {
      ownerId: memberId,
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '如期回款全额到账',
      feedbackTags: ['用神精准'],
      userNotes: '管理员核验补录'
    }
  });
  assert.equal(adminVerify.status, 200);
  assert.equal(adminVerify.data.verification.outcome, 'accurate');

  const readingDetail = await requestJson(baseUrl, `/api/admin/readings/${chart1Id}?ownerId=${memberId}`, { token: adminToken });
  assert.equal(readingDetail.status, 200);
  assert.equal(readingDetail.data.verification.actualEvent, '如期回款全额到账');

  // 管理员删除指定用户单条卦录
  const delReading = await requestJson(baseUrl, `/api/admin/readings/${chart2Id}?ownerId=${memberId}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(delReading.status, 200);
  assert.equal(delReading.data.deleted, true);

  const afterDelReadings = await requestJson(baseUrl, `/api/admin/readings?userIds=${memberId}`, { token: adminToken });
  assert.equal(afterDelReadings.data.total, 1);

  // 管理员删除用户级联清理名下卦录
  const delUser = await requestJson(baseUrl, `/api/admin/users/${memberId}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(delUser.status, 200);
  assert.equal(delUser.data.deleted, true);

  const afterUserDel = await requestJson(baseUrl, `/api/admin/readings?userIds=${memberId}`, { token: adminToken });
  assert.equal(afterUserDel.data.total, 0);

  // 3. CLI --create-admin 与 --promote-admin 运维指令验证（独立隔离目录与生命周期）
  const cliWorkDir = createIsolatedTempDir('admin-cli');
  const cliDbPath = join(cliWorkDir, 'cli-admin.db');
  let cliApp = null;
  t.after(async () => {
    if (cliApp) await cliApp.close();
    cleanupDbFiles(cliDbPath);
    rmSync(cliWorkDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const cliCreateRaw = execFileSync(
    process.execPath,
    [CLI_PATH, '--create-admin', 'ops_admin', 'OpsPass1234', '--display-name', '运维主管', '--db', cliDbPath, '--format', 'json'],
    { cwd: PROJECT_ROOT, encoding: 'utf8' }
  );
  const cliCreate = JSON.parse(cliCreateRaw);
  assert.equal(cliCreate.ok, true);
  assert.equal(cliCreate.user.role, 'admin');

  cliApp = await startEphemeralServer({ dbPath: cliDbPath, runtimeMode: 'web-server' });
  await requestJson(cliApp.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'to_promote', password: 'PromotePass1' }
  });
  await cliApp.close();
  cliApp = null;
  const cliPromoteRaw = execFileSync(
    process.execPath,
    [CLI_PATH, '--promote-admin', 'to_promote', '--db', cliDbPath, '--format', 'json'],
    { cwd: PROJECT_ROOT, encoding: 'utf8' }
  );
  const cliPromote = JSON.parse(cliPromoteRaw);
  assert.equal(cliPromote.ok, true);
  assert.equal(cliPromote.user.role, 'admin');
});

test('门禁2C：选定用户记录定向决策更新闭环（selected_users 严格隔离 + global_default 新用户继承）', async (t) => {
  const workDir = createIsolatedTempDir('admin-targeted-opt');
  const dbPath = join(workDir, 'admin-targeted-opt.db');
  const app = await startEphemeralServer({ dbPath, runtimeMode: 'web-server' });
  const { baseUrl } = app;
  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const adminToken = (await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  })).data.token;

  // 1. 注册用户 A、用户 B 与空样本用户 Empty
  const regA = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'cohort_user_a', password: 'UserAPass123', displayName: '样本用户A' }
  });
  const regB = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'cohort_user_b', password: 'UserBPass123', displayName: '样本用户B' }
  });
  const regEmpty = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'cohort_empty', password: 'UserEPass123', displayName: '无样本用户' }
  });
  const userAId = regA.data.user.id;
  const userAToken = regA.data.token;
  const userBId = regB.data.user.id;
  const userBToken = regB.data.token;
  const emptyUserId = regEmpty.data.user.id;

  // 2. 构造用户 A：3 条含「应期偏晚」「忽视空破」反馈的已验卦
  const userACharts = [];
  const aFixtures = [
    { lines: [7, 8, 9, 7, 8, 7], question: '求财合作何时落地', datetime: '2026-07-01T09:00:00+08:00' },
    { lines: [8, 7, 6, 8, 7, 9], question: '面试复试通知应期', datetime: '2026-07-05T11:30:00+08:00' },
    { lines: [7, 9, 8, 7, 6, 7], question: '尾款催收何时回款', datetime: '2026-07-09T15:15:00+08:00' }
  ];
  for (const fx of aFixtures) {
    const cast = await requestJson(baseUrl, '/api/divine', {
      method: 'POST',
      token: userAToken,
      body: { mode: 'liuyao', method: 'manual', ...fx }
    });
    assert.equal(cast.status, 200);
    userACharts.push(cast.data.chartId);
    const v = await requestJson(baseUrl, `/api/readings/${cast.data.chartId}/verify`, {
      method: 'PUT',
      token: userAToken,
      body: {
        outcome: 'partial',
        accuracyScore: 2,
        timingMatch: 'late',
        actualEvent: '出空填实后才迟迟兑现',
        feedbackTags: ['应期偏晚', '忽视空破'],
        userNotes: '断语未提示旬空延迟'
      }
    });
    assert.equal(v.status, 200);
  }

  // 3. 构造用户 B：2 条完全「准确」的已验卦（绝不可混入用户 A 定向分析）
  const userBCharts = [];
  const bFixtures = [
    { lines: [8, 8, 7, 8, 7, 7], question: '出行天气与行程', datetime: '2026-07-03T08:00:00+08:00' },
    { lines: [7, 7, 8, 7, 8, 8], question: '考证笔试结果', datetime: '2026-07-06T16:00:00+08:00' }
  ];
  for (const fx of bFixtures) {
    const cast = await requestJson(baseUrl, '/api/divine', {
      method: 'POST',
      token: userBToken,
      body: { mode: 'liuyao', method: 'manual', ...fx }
    });
    assert.equal(cast.status, 200);
    userBCharts.push(cast.data.chartId);
    const v = await requestJson(baseUrl, `/api/readings/${cast.data.chartId}/verify`, {
      method: 'PUT',
      token: userBToken,
      body: {
        outcome: 'accurate',
        accuracyScore: 5,
        timingMatch: 'exact',
        actualEvent: '如期准确应验',
        feedbackTags: [],
        userNotes: '完全吻合'
      }
    });
    assert.equal(v.status, 200);
  }

  // 4. 空样本用户定向优化返回 needsFeedback: true
  const emptyOpt = await requestJson(baseUrl, '/api/admin/strategy/optimize', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [emptyUserId], targetScope: 'selected_users', apply: false, preferAi: false }
  });
  assert.equal(emptyOpt.status, 200);
  assert.equal(emptyOpt.data.ok, false);
  assert.equal(emptyOpt.data.needsFeedback, true);

  // 5. 仅选定用户 A 的 3 条记录运行定向优化（apply: false）
  const optA = await requestJson(baseUrl, '/api/admin/strategy/optimize', {
    method: 'POST',
    token: adminToken,
    body: {
      userIds: [userAId],
      chartIds: userACharts,
      targetScope: 'selected_users',
      apply: false,
      preferAi: false,
      focusNote: '仅针对用户 A 的应期偏晚与忽视空破样本校准'
    }
  });
  assert.equal(optA.status, 200);
  assert.equal(optA.data.ok, true);
  assert.equal(optA.data.run.status, 'proposed');
  assert.equal(optA.data.run.sampleCount, 3, '分析样本数必须精准等于用户 A 的 3 条');
  assert.equal(optA.data.cohortSummary.sampleCount, 3);
  assert.deepEqual(optA.data.cohortSummary.matchedUserIds, [userAId], '绝不可混入用户 B');

  const userBSet = new Set(userBCharts);
  for (const evId of optA.data.run.evidenceChartIds) {
    assert.equal(userBSet.has(evId), false, `证据样本绝不可包含用户 B 卦录 ${evId}`);
  }

  const diffPaths = new Map(optA.data.run.diff.map((d) => [d.path, d]));
  assert.ok(diffPaths.has('liuyaoWeights.xunkongPenalty'), 'Diff 必须包含 xunkongPenalty 上调');
  assert.ok(
    diffPaths.get('liuyaoWeights.xunkongPenalty').after > diffPaths.get('liuyaoWeights.xunkongPenalty').before,
    'xunkongPenalty 应上调'
  );
  assert.equal(diffPaths.get('liuyaoWeights.yingqiBias')?.after, 'conservative', 'yingqiBias 应调整为 conservative');

  // 未采纳前用户 A 与用户 B 均保持 v1
  const stratABefore = (await requestJson(baseUrl, '/api/strategy/current', { token: userAToken })).data.strategy;
  const stratBBefore = (await requestJson(baseUrl, '/api/strategy/current', { token: userBToken })).data.strategy;
  assert.equal(stratABefore.version, 1);
  assert.equal(stratBBefore.version, 1);

  // 6. 采纳并下发给用户 A（selected_users）
  const applyA = await requestJson(baseUrl, `/api/admin/strategy/optimizations/${optA.data.run.id}/apply`, {
    method: 'POST',
    token: adminToken,
    body: {}
  });
  assert.equal(applyA.status, 200);
  assert.equal(applyA.data.ok, true);
  assert.equal(applyA.data.run.status, 'applied');
  assert.equal(applyA.data.appliedResult.targetScope, 'selected_users');
  assert.deepEqual(applyA.data.appliedResult.affectedUserIds, [userAId]);

  const stratAAfter = (await requestJson(baseUrl, '/api/strategy/current', { token: userAToken })).data.strategy;
  const stratBAfter = (await requestJson(baseUrl, '/api/strategy/current', { token: userBToken })).data.strategy;
  assert.equal(stratAAfter.version, 2, '用户 A 策略应升至 v2');
  assert.equal(stratAAfter.config.liuyaoWeights.yingqiBias, 'conservative');
  assert.ok(stratAAfter.config.liuyaoWeights.xunkongPenalty > stratABefore.config.liuyaoWeights.xunkongPenalty);
  assert.equal(stratBAfter.version, 1, '用户 B 策略必须严格保持 v1 不受影响');
  assert.equal(stratBAfter.config.liuyaoWeights.yingqiBias, stratBBefore.config.liuyaoWeights.yingqiBias);
  assert.equal(stratBAfter.config.liuyaoWeights.xunkongPenalty, stratBBefore.config.liuyaoWeights.xunkongPenalty);

  // 验证用户 A 新排盘实际使用 v2 策略
  const newCastA = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    token: userAToken,
    body: { mode: 'liuyao', method: 'manual', lines: [7, 8, 7, 8, 9, 7], question: '验证v2新策略生效' }
  });
  assert.equal(newCastA.status, 200);
  assert.equal(newCastA.data.strategy.version, 2);

  // 7. 测试驳回提案不可再采纳
  const optToReject = await requestJson(baseUrl, '/api/admin/strategy/optimize', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [userAId], targetScope: 'global_default', apply: false, preferAi: false }
  });
  const rejectRes = await requestJson(baseUrl, `/api/admin/strategy/optimizations/${optToReject.data.run.id}/reject`, {
    method: 'POST',
    token: adminToken,
    body: {}
  });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.data.run.status, 'rejected');

  const applyRejected = await requestJson(baseUrl, `/api/admin/strategy/optimizations/${optToReject.data.run.id}/apply`, {
    method: 'POST',
    token: adminToken,
    body: {}
  });
  assert.equal(applyRejected.status, 400, '已驳回提案不可再次采纳');

  // 8. 测试 targetScope: 'global_default' 下发，断言新注册用户 C 自动继承最新全局默认策略
  const optGlobal = await requestJson(baseUrl, '/api/admin/strategy/optimize', {
    method: 'POST',
    token: adminToken,
    body: {
      userIds: [userAId],
      targetScope: 'global_default',
      apply: true,
      preferAi: false
    }
  });
  assert.equal(optGlobal.status, 200);
  assert.equal(optGlobal.data.ok, true);
  assert.equal(optGlobal.data.run.status, 'applied');
  assert.equal(optGlobal.data.appliedResult.targetScope, 'global_default');
  const expectedGlobalConfig = optGlobal.data.appliedResult.globalStrategy.config;
  assert.equal(expectedGlobalConfig.liuyaoWeights.yingqiBias, 'conservative');

  const regC = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'new_user_c', password: 'UserCPass123', displayName: '新继承用户C' }
  });
  assert.equal(regC.status, 200);
  const stratC = (await requestJson(baseUrl, '/api/strategy/current', { token: regC.data.token })).data.strategy;
  assert.equal(stratC.version, 1);
  assert.equal(
    stratC.config.liuyaoWeights.yingqiBias,
    expectedGlobalConfig.liuyaoWeights.yingqiBias,
    '新注册用户 C 必须自动继承最新全局默认策略 yingqiBias'
  );
  assert.equal(
    stratC.config.liuyaoWeights.xunkongPenalty,
    expectedGlobalConfig.liuyaoWeights.xunkongPenalty,
    '新注册用户 C 必须自动继承最新全局默认策略 xunkongPenalty'
  );

  // 管理员审计列表可见历史定向优化记录
  const optLogs = await requestJson(baseUrl, '/api/admin/strategy/optimizations', { token: adminToken });
  assert.equal(optLogs.status, 200);
  assert.ok(optLogs.data.items.length >= 3);
  assert.equal(optLogs.data.globalStrategy.config.liuyaoWeights.yingqiBias, 'conservative');

  const rollbackPath = run => `/api/admin/strategy/optimizations/${run.id}/rollback`;
  const post = (path, token = adminToken, body = {}) => requestJson(baseUrl, path, { method: 'POST', token, body });
  const getActive = async token => (await requestJson(baseUrl, '/api/strategy/current', { token })).data.strategy;
  assert.equal((await post(rollbackPath(optA.data.run), userAToken)).status, 403);
  assert.equal((await post(rollbackPath(optA.data.run), '')).status, 401);
  assert.equal((await post(rollbackPath(optToReject.data.run))).status, 400);

  assert.equal((await post(`/api/strategy/optimizations/${optA.data.run.id}/reject`)).status, 404);

  // A subsequent site-wide decision shadows the older decision. Do not partially revert it.
  const all = await post('/api/admin/strategy/optimize', adminToken, {
    userIds: [userAId], targetScope: 'all_users', apply: true, preferAi: false,
    focusNote: '校准全站策略'
  });
  // A zero-diff diagnosis may remain a proposal, so apply through the review path if needed.
  assert.equal(all.status, 200);
  const allRun = all.data.run;
  if (allRun.status === 'proposed') assert.equal((await post(`/api/admin/strategy/optimizations/${allRun.id}/apply`)).status, 200);
  assert.equal((await post(rollbackPath(optA.data.run))).status, 409);
  assert.equal((await post(rollbackPath(optGlobal.data.run))).status, 409);
  const allA = await getActive(userAToken);
  const allB = await getActive(userBToken);
  assert.notEqual(allA.id, stratAAfter.id);
  assert.notEqual(allB.id, stratBBefore.id);
  const allGlobal = app.server.db.getGlobalDefaultStrategy().id;
  const allLocal = app.server.db.getActiveStrategy().id;
  app.server.db.activateStrategyVersion(stratBBefore.id, userBId);
  assert.equal((await post(rollbackPath(allRun))).status, 409);
  assert.equal(app.server.db.getGlobalDefaultStrategy().id, allGlobal);
  assert.equal(app.server.db.getActiveStrategy().id, allLocal);
  assert.equal((await getActive(userAToken)).id, allA.id);
  app.server.db.activateStrategyVersion(allB.id, userBId);

  // Reproduce the legacy all_users receipt: it contained only the global version and original user IDs.
  const old = app.server.db.getOptimizationRun(allRun.id);
  const { globalStrategy, affectedUserIds, affectedUserCount, targetScope } = old.metrics.appliedResult;
  app.server.db.updateOptimizationRun(allRun.id, { metrics: {
    ...old.metrics, appliedResult: { globalStrategy, affectedUserIds, affectedUserCount, targetScope }
  } });
  const legacyMetrics = app.server.db.getOptimizationRun(allRun.id).metrics;
  app.server.db.updateOptimizationRun(allRun.id, { metrics: { ...legacyMetrics, appliedResult: {
    ...legacyMetrics.appliedResult, affectedUserIds: [...affectedUserIds, 'missing'], affectedUserCount: affectedUserCount + 1
  } } });
  assert.equal((await post(rollbackPath(allRun))).status, 409);
  assert.equal(app.server.db.getGlobalDefaultStrategy().id, allGlobal);
  app.server.db.updateOptimizationRun(allRun.id, { metrics: legacyMetrics });
  const undoneAll = await post(rollbackPath(allRun));
  assert.equal(undoneAll.status, 200, JSON.stringify(undoneAll.data));
  assert.equal(undoneAll.data.run.status, 'rolled_back');
  assert.equal((await getActive(userAToken)).id, stratAAfter.id);
  assert.equal((await getActive(userBToken)).id, stratBBefore.id);
  assert.equal((await post(rollbackPath(allRun))).data.changed, false);
  assert.equal((await post(`/api/admin/strategy/optimizations/${allRun.id}/apply`)).status, 400);
  assert.equal((await post(`/api/admin/strategy/optimizations/${allRun.id}/reject`)).status, 400);
  assert.equal((await post(rollbackPath(optGlobal.data.run))).status, 200);
  assert.equal(app.server.db.getGlobalDefaultStrategy().version, 1);
  assert.equal(app.server.db.getActiveStrategy().version, 1);
  assert.equal((await getActive(regC.data.token)).id, stratC.id, '后来注册的账号不属于全局模板回退目标');
  assert.equal((await post(rollbackPath(optA.data.run))).status, 200);
  assert.equal((await getActive(userAToken)).id, stratABefore.id);
  const audit = await requestJson(baseUrl, '/api/admin/audit-logs?action=admin.strategy_rollback', { token: adminToken });
  assert.equal(audit.data.total, 3, '重复回退和冲突请求不能产生成功审计');

});
