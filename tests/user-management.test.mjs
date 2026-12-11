import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../src/db/database.mjs';
import { createAppServer } from '../src/server.mjs';
import { connectRemoteAccount } from '../src/sync/sync-engine.mjs';
process.env.YIJING_ADMIN_PASSWORD = 'admin123456';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const WORKSPACE_TEMP_PARENT = resolve(PROJECT_ROOT, '..', 'temp');
const CLI_PATH = join(PROJECT_ROOT, 'src', 'cli.mjs');

/**
 * 创建测试隔离临时目录（优先落在工作区 temp/ums-verify，CI 无上层 temp 时回退系统临时目录）。
 *
 * @param {string} prefix 目录前缀
 * @returns {string} 新建隔离临时目录绝对路径
 */
function createIsolatedTempDir(prefix) {
  const baseDir = existsSync(WORKSPACE_TEMP_PARENT)
    ? join(WORKSPACE_TEMP_PARENT, 'ums-verify')
    : tmpdir();
  mkdirSync(baseDir, { recursive: true });
  return mkdtempSync(join(baseDir, `${prefix}-`));
}

/**
 * 清理 SQLite 主库及 WAL/SHM 附属文件。
 *
 * @param {string} dbPath 数据库文件路径
 */
function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`;
    if (existsSync(file)) rmSync(file, { force: true });
  }
}

/**
 * 发送 JSON HTTP 请求并返回状态码、解析体、原始文本与响应头。
 *
 * @param {string} baseUrl 服务基础 URL
 * @param {string} path 路由路径
 * @param {object} [options] 请求选项
 * @param {string} [options.method='GET'] HTTP 方法
 * @param {string} [options.token] 可选 Bearer Token
 * @param {any} [options.body] 可选 JSON 请求体
 * @returns {Promise<{ status: number, data: any, text: string, headers: Headers }>} 响应结果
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
  return { status: res.status, data, text, headers: res.headers };
}

/**
 * 启动绑定随机空闲端口的应用服务器并返回运行句柄。
 *
 * @param {object} opts createAppServer 选项
 * @returns {Promise<{ server: import('node:http').Server, baseUrl: string, close: () => Promise<void> }>} 服务句柄
 */
async function startUmsServer(opts) {
  const server = createAppServer({ rateLimit: false, runtimeMode: 'web-server', ...opts });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose()))
  };
}

test('门禁UMS-1：5档注册策略、必填邮箱与申请说明校验、政策公开探针及旧库 users 表无损迁移', async (t) => {
  const workDir = createIsolatedTempDir('ums-policy');
  const legacyDbPath = join(workDir, 'legacy-users.db');
  const dbPath = join(workDir, 'ums-policy.db');
  const app = await startUmsServer({ dbPath });
  const { baseUrl } = app;

  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    cleanupDbFiles(legacyDbPath);
    rmSync(workDir, { recursive: true, force: true });
  });

  // 1. 旧库 users 表无损自动迁移
  const rawLegacy = new DatabaseSync(legacyDbPath);
  rawLegacy.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO users VALUES ('usr_legacy_01', 'legacy_user', 'legacy@test.com', '旧版易友', 'scrypt$00$00', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z');
  `);
  rawLegacy.close();

  const migratedDb = createDatabase(legacyDbPath);
  const migratedUser = migratedDb.getUserById('usr_legacy_01');
  assert.equal(migratedUser.username, 'legacy_user');
  assert.equal(migratedUser.status, 'active');
  assert.equal(migratedUser.bio, '');
  assert.equal(migratedUser.loginCount, 0);
  assert.equal(migratedUser.registerNote, '');
  assert.equal(migratedDb.getAuthPolicy().registrationMode, 'open');
  migratedDb.close();

  // 管理员登录
  const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456', deviceLabel: 'Admin-Policy' }
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  // 2. 档位 1：open（开放注册，即时激活并签发会话）
  const initPolicy = await reqJson(baseUrl, '/api/auth/policy');
  assert.equal(initPolicy.status, 200);
  assert.equal(initPolicy.data.policy.registrationMode, 'open');

  const regOpen = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'open_user', password: 'Password123', displayName: '开放易友' }
  });
  assert.equal(regOpen.status, 200);
  assert.equal(regOpen.data.pendingApproval, false);
  assert.equal(regOpen.data.user.status, 'active');
  assert.ok(regOpen.data.token, 'open 策略下注册应立即签发 token');

  // 3. 档位 2：approval + requireEmailOnRegister + requireReasonOnApproval
  const setApproval = await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: {
      registrationMode: 'approval',
      requireEmailOnRegister: true,
      requireReasonOnApproval: true
    }
  });
  assert.equal(setApproval.status, 200);
  assert.equal(setApproval.data.settings.registrationMode, 'approval');
  assert.equal(setApproval.data.settings.requireEmailOnRegister, true);
  assert.equal(setApproval.data.settings.requireReasonOnApproval, true);

  const missingEmail = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'appr_u1', password: 'Password123', registerNote: '学习纳甲六爻' }
  });
  assert.equal(missingEmail.status, 400);

  const missingReason = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'appr_u1', email: 'appr1@test.com', password: 'Password123' }
  });
  assert.equal(missingReason.status, 400);

  const regApprovalOk = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'appr_u1', email: 'appr1@test.com', password: 'Password123', registerNote: '易学典籍研习申请' }
  });
  assert.equal(regApprovalOk.status, 200);
  assert.equal(regApprovalOk.data.pendingApproval, true);
  assert.equal(regApprovalOk.data.status, 'pending');
  assert.equal(regApprovalOk.data.token, undefined);
  assert.equal(regApprovalOk.headers.get('set-cookie'), null);

  // 4. 档位 3：invite_only（无邀请码拒绝，有效邀请码直通）
  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { registrationMode: 'invite_only', requireEmailOnRegister: false, requireReasonOnApproval: false }
  });
  const noCodeInInviteOnly = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'nocode_u', password: 'Password123' }
  });
  assert.equal(noCodeInInviteOnly.status, 400);

  const invCreate = await reqJson(baseUrl, '/api/admin/invites', {
    method: 'POST',
    token: adminToken,
    body: { count: 1, prefix: 'ONLY', maxUses: 1, autoApprove: true }
  });
  const onlyCode = invCreate.data.invite.code;
  const regWithCode = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'withcode_u', password: 'Password123', inviteCode: onlyCode }
  });
  assert.equal(regWithCode.status, 200);
  assert.equal(regWithCode.data.pendingApproval, false);
  assert.equal(regWithCode.data.user.status, 'active');
  assert.ok(regWithCode.data.token);

  // 5. 档位 4：invite_or_approval（有码直通、无码进审核队列）
  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { registrationMode: 'invite_or_approval', requireReasonOnApproval: true }
  });
  const invOrAppr = await reqJson(baseUrl, '/api/admin/invites', {
    method: 'POST',
    token: adminToken,
    body: { count: 1, prefix: 'FAST', maxUses: 1, autoApprove: true }
  });
  const fastReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'fast_u', password: 'Password123', inviteCode: invOrAppr.data.invite.code }
  });
  assert.equal(fastReg.status, 200);
  assert.equal(fastReg.data.pendingApproval, false);
  assert.equal(fastReg.data.user.status, 'active');

  const slowMissingNote = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'slow_u', password: 'Password123' }
  });
  assert.equal(slowMissingNote.status, 400, '无邀请码进审核且开启 requireReasonOnApproval 时必须填说明');

  const slowReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'slow_u', password: 'Password123', registerNote: '无邀请码提交审核' }
  });
  assert.equal(slowReg.status, 200);
  assert.equal(slowReg.data.pendingApproval, true);
  assert.equal(slowReg.data.user.status, 'pending');

  // 6. 档位 5：closed（全面拒绝，即使带邀请码也返回 403 REGISTRATION_CLOSED）
  const invForClosed = await reqJson(baseUrl, '/api/admin/invites', {
    method: 'POST',
    token: adminToken,
    body: { count: 1, prefix: 'CLS', maxUses: 1 }
  });
  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { registrationMode: 'closed' }
  });
  const closedReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'closed_u', password: 'Password123', inviteCode: invForClosed.data.invite.code }
  });
  assert.equal(closedReg.status, 403);
  assert.equal(closedReg.data.code, 'REGISTRATION_CLOSED');
});

test('门禁UMS-2：邀请码单/批量签发、绑定邮箱、过期/用尽/吊销校验、并发原子核销防超发与核销明细追踪', async (t) => {
  const workDir = createIsolatedTempDir('ums-invites');
  const dbPath = join(workDir, 'ums-invites.db');
  const app = await startUmsServer({ dbPath });
  const { baseUrl } = app;

  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true });
  });

  const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  });
  const adminToken = adminLogin.data.token;

  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { registrationMode: 'invite_only' }
  });

  // 1. 批量签发 3 枚邀请码 + 校验前缀与元数据
  const batchInv = await reqJson(baseUrl, '/api/admin/invites', {
    method: 'POST',
    token: adminToken,
    body: { count: 3, prefix: 'BAT', role: 'user', autoApprove: true, maxUses: 1, expiresInDays: 7, note: '批量特邀' }
  });
  assert.equal(batchInv.status, 200);
  assert.equal(batchInv.data.items.length, 3);
  for (const item of batchInv.data.items) {
    assert.ok(item.code.startsWith('BAT-'));
    assert.equal(item.effectiveStatus, 'active');
    assert.equal(item.remainingUses, 1);
  }

  // 2. 绑定邮箱校验（不匹配拒收，大小写不敏感匹配放行）
  const boundInv = await reqJson(baseUrl, '/api/admin/invites', {
    method: 'POST',
    token: adminToken,
    body: { count: 1, prefix: 'VIP', boundEmail: 'vip@yijing.test', maxUses: 1, autoApprove: true }
  });
  const boundCode = boundInv.data.invite.code;

  const wrongEmailReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'vip_wrong', email: 'other@yijing.test', password: 'Password123', inviteCode: boundCode }
  });
  assert.equal(wrongEmailReg.status, 400);

  const okEmailReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'vip_match', email: 'VIP@YIJING.TEST', password: 'Password123', inviteCode: boundCode.toLowerCase() }
  });
  assert.equal(okEmailReg.status, 200);
  assert.equal(okEmailReg.data.user.inviteCode, boundCode);

  // 用尽后再使用必须被拒且预览返回 valid=false
  const exhaustedPreview = await reqJson(baseUrl, `/api/auth/policy?invite=${encodeURIComponent(boundCode)}`);
  assert.equal(exhaustedPreview.data.invitePreview.valid, false);
  const exhaustedReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'vip_second', email: 'vip@yijing.test', password: 'Password123', inviteCode: boundCode }
  });
  assert.equal(exhaustedReg.status, 400);

  // 3. 过期邀请码校验（将 expires_at 调整到过去时间）
  const expInv = batchInv.data.items[0];
  const rawDb = new DatabaseSync(dbPath);
  rawDb.prepare('UPDATE invitations SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', expInv.id);
  rawDb.close();

  const expPreview = await reqJson(baseUrl, `/api/auth/policy?invite=${encodeURIComponent(expInv.code)}`);
  assert.equal(expPreview.data.invitePreview.valid, false);
  const expReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'exp_u', password: 'Password123', inviteCode: expInv.code }
  });
  assert.equal(expReg.status, 400);

  const listExpired = await reqJson(baseUrl, '/api/admin/invites?status=expired', { token: adminToken });
  assert.ok(listExpired.data.items.some((i) => i.id === expInv.id && i.effectiveStatus === 'expired'));

  // 4. 吊销与恢复校验
  const revInv = batchInv.data.items[1];
  const revokeRes = await reqJson(baseUrl, `/api/admin/invites/${revInv.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { status: 'revoked', note: '临时作废' }
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.data.invite.effectiveStatus, 'revoked');

  const revReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'rev_u', password: 'Password123', inviteCode: revInv.code }
  });
  assert.equal(revReg.status, 400);

  const reactivateRes = await reqJson(baseUrl, `/api/admin/invites/${revInv.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { status: 'active' }
  });
  assert.equal(reactivateRes.status, 200);
  assert.equal(reactivateRes.data.invite.effectiveStatus, 'active');

  // 5. 并发原子核销防超发（8 个并发注册同时争抢 maxUses=1 邀请码，严格仅 1 人成功）
  const raceCode = batchInv.data.items[2].code;
  const raceId = batchInv.data.items[2].id;
  const raceResults = await Promise.all(
    Array.from({ length: 8 }, (_, idx) => reqJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: `race_user_${idx}`, password: 'Password123', inviteCode: raceCode }
    }))
  );
  const succeeded = raceResults.filter((r) => r.status === 200);
  const rejected = raceResults.filter((r) => r.status === 400);
  assert.equal(succeeded.length, 1, `maxUses=1 并发核销必须严格仅有 1 次成功，实得 ${succeeded.length}`);
  assert.equal(rejected.length, 7, `其余 7 次并发请求必须被原子拦截，实得 ${rejected.length}`);

  // 6. 核销明细追踪验证
  const listAllInv = await reqJson(baseUrl, '/api/admin/invites?status=all', { token: adminToken });
  const raceRecord = listAllInv.data.items.find((i) => i.id === raceId);
  assert.equal(raceRecord.effectiveStatus, 'exhausted');
  assert.equal(raceRecord.usedCount, 1);
  assert.equal(raceRecord.remainingUses, 0);
  assert.equal(raceRecord.usages.length, 1);
  assert.equal(raceRecord.usages[0].username, succeeded[0].data.user.username);
});

test('门禁UMS-3：审核工作流（pending/rejected/approved）与管理员批量审批/启禁/改角色及自身与唯一管理员保护', async (t) => {
  const workDir = createIsolatedTempDir('ums-reviews');
  const dbPath = join(workDir, 'ums-reviews.db');
  const app = await startUmsServer({ dbPath });
  const { baseUrl } = app;

  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true });
  });

  const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  });
  const adminToken = adminLogin.data.token;
  const adminId = adminLogin.data.user.id;

  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { registrationMode: 'approval', requireReasonOnApproval: false }
  });

  // 注册 3 个待审账号
  const regA = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'review_a', email: 'a@test.com', password: 'Password123', registerNote: '申请A' }
  });
  const regB = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'review_b', email: 'b@test.com', password: 'Password123', registerNote: '申请B' }
  });
  const regC = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'review_c', email: 'c@test.com', password: 'Password123', registerNote: '申请C' }
  });
  for (const r of [regA, regB, regC]) {
    assert.equal(r.status, 200);
    assert.equal(r.data.pendingApproval, true);
    assert.equal(r.data.token, undefined, '待审核注册不得签发 token');
    assert.equal(r.headers.get('set-cookie'), null, '待审核注册不得下发 Set-Cookie');
  }
  const idA = regA.data.user.id;
  const idB = regB.data.user.id;
  const idC = regC.data.user.id;

  // pending 登录返回 403 ACCOUNT_PENDING
  const loginPendingA = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'review_a', password: 'Password123' }
  });
  assert.equal(loginPendingA.status, 403);
  assert.equal(loginPendingA.data.code, 'ACCOUNT_PENDING');

  // 审核队列待审计数为 3
  const queueRes = await reqJson(baseUrl, '/api/admin/reviews?status=pending', { token: adminToken });
  assert.equal(queueRes.status, 200);
  assert.equal(queueRes.data.pendingCount, 3);
  assert.equal(queueRes.data.items.length, 3);

  // 驳回 review_a → 登录返回 403 ACCOUNT_REJECTED 并带出驳回理由
  const rejA = await reqJson(baseUrl, `/api/admin/users/${idA}/reject`, {
    method: 'POST',
    token: adminToken,
    body: { reviewNote: '请补充真实易学研习说明' }
  });
  assert.equal(rejA.status, 200);
  assert.equal(rejA.data.user.status, 'rejected');

  const loginRejA = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'review_a', password: 'Password123' }
  });
  assert.equal(loginRejA.status, 403);
  assert.equal(loginRejA.data.code, 'ACCOUNT_REJECTED');
  assert.equal(loginRejA.data.reviewNote, '请补充真实易学研习说明');

  // 单条审批通过 review_a → 可正常登录并记录 loginCount / lastLoginAt
  const apprA = await reqJson(baseUrl, `/api/admin/users/${idA}/approve`, {
    method: 'POST',
    token: adminToken,
    body: { reviewNote: '补充材料合规，准予通过' }
  });
  assert.equal(apprA.status, 200);
  assert.equal(apprA.data.user.status, 'active');

  const loginOkA = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'review_a', password: 'Password123' }
  });
  assert.equal(loginOkA.status, 200);
  assert.equal(loginOkA.data.user.loginCount, 1);
  assert.ok(loginOkA.data.user.lastLoginAt);

  // 批量审批通过 review_b 与 review_c
  const batchApprove = await reqJson(baseUrl, '/api/admin/users/batch-action', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [idB, idC], action: 'approve', reviewNote: '批量审验通过' }
  });
  assert.equal(batchApprove.status, 200);
  assert.equal(batchApprove.data.affectedCount, 2);

  // 批量禁用（携带自身 adminId 必须跳过保护）
  const batchDisable = await reqJson(baseUrl, '/api/admin/users/batch-action', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [adminId, idB], action: 'disable' }
  });
  assert.equal(batchDisable.status, 200);
  assert.equal(batchDisable.data.affectedCount, 1);
  assert.deepEqual(batchDisable.data.skippedIds, [adminId]);

  const loginDisabledB = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'review_b', password: 'Password123' }
  });
  assert.equal(loginDisabledB.status, 403);
  assert.equal(loginDisabledB.data.code, 'ACCOUNT_DISABLED');

  // 批量重新启用
  const batchEnable = await reqJson(baseUrl, '/api/admin/users/batch-action', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [idB], action: 'enable' }
  });
  assert.equal(batchEnable.status, 200);
  assert.equal(batchEnable.data.affectedCount, 1);

  // 批量降权唯一管理员必须被拦截跳过
  const batchDemoteSelf = await reqJson(baseUrl, '/api/admin/users/batch-action', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [adminId], action: 'set_role', role: 'user' }
  });
  assert.equal(batchDemoteSelf.status, 200);
  assert.equal(batchDemoteSelf.data.affectedCount, 0);
  assert.deepEqual(batchDemoteSelf.data.skippedIds, [adminId]);

  // 批量提权 review_b 为管理员，再由 review_b 尝试降权 admin（仍有 1 名活跃管理员 review_b，允许）；但若尝试把最后 1 名活跃管理员降权则保护
  const batchPromoteB = await reqJson(baseUrl, '/api/admin/users/batch-action', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [idB], action: 'set_role', role: 'admin' }
  });
  assert.equal(batchPromoteB.status, 200);
  assert.equal(batchPromoteB.data.affectedCount, 1);

  const batchDemoteB = await reqJson(baseUrl, '/api/admin/users/batch-action', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [idB], action: 'set_role', role: 'user' }
  });
  assert.equal(batchDemoteB.status, 200);
  assert.equal(batchDemoteB.data.affectedCount, 1);
});

test('门禁UMS-4：普通用户配额邀请（开关控制 + 配额上限 + 吊销释放 + 受邀易友追踪）', async (t) => {
  const workDir = createIsolatedTempDir('ums-user-invites');
  const dbPath = join(workDir, 'ums-user-invites.db');
  const app = await startUmsServer({ dbPath });
  const { baseUrl } = app;

  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true });
  });

  const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  });
  const adminToken = adminLogin.data.token;

  const regU1 = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'inviter_u1', password: 'Password123', displayName: '引路易友' }
  });
  const u1Token = regU1.data.token;
  const u1Id = regU1.data.user.id;

  // 1. 关闭 allowUserInvite 时禁止普通用户创建邀请码
  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { allowUserInvite: false, userInviteQuota: 2 }
  });
  const blockedInv = await reqJson(baseUrl, '/api/account/invites', {
    method: 'POST',
    token: u1Token,
    body: { maxUses: 1 }
  });
  assert.equal(blockedInv.status, 403);

  // 2. 开启 allowUserInvite + 限额 2 枚 + 免审直通
  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: {
      registrationMode: 'invite_or_approval',
      allowUserInvite: true,
      userInviteQuota: 2,
      userInviteAutoApprove: true
    }
  });

  const inv1 = await reqJson(baseUrl, '/api/account/invites', {
    method: 'POST',
    token: u1Token,
    body: { maxUses: 1, expiresInDays: 7, note: '同门一号' }
  });
  assert.equal(inv1.status, 200);
  assert.equal(inv1.data.invite.role, 'user');
  assert.equal(inv1.data.remainingQuota, 1);

  const inv2 = await reqJson(baseUrl, '/api/account/invites', {
    method: 'POST',
    token: u1Token,
    body: { maxUses: 2, note: '同门二号' }
  });
  assert.equal(inv2.status, 200);
  assert.equal(inv2.data.remainingQuota, 0);

  // 超配额创建被拒绝
  const inv3 = await reqJson(baseUrl, '/api/account/invites', {
    method: 'POST',
    token: u1Token,
    body: { maxUses: 1 }
  });
  assert.equal(inv3.status, 400);

  // 吊销未使用的 inv2 释放配额
  const revInv2 = await reqJson(baseUrl, `/api/account/invites/${inv2.data.invite.id}`, {
    method: 'DELETE',
    token: u1Token
  });
  assert.equal(revInv2.status, 200);
  assert.equal(revInv2.data.invite.status, 'revoked');

  // 使用 inv1 注册新用户，验证受邀列表与 /api/auth/me 统计
  const friendReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'friend_u2', password: 'Password123', displayName: '受邀同门', inviteCode: inv1.data.invite.code }
  });
  assert.equal(friendReg.status, 200);
  assert.equal(friendReg.data.pendingApproval, false);
  assert.equal(friendReg.data.user.invitedBy, u1Id);
  assert.equal(friendReg.data.user.inviterName, '引路易友');

  const myInvOverview = await reqJson(baseUrl, '/api/account/invites', { token: u1Token });
  assert.equal(myInvOverview.status, 200);
  assert.equal(myInvOverview.data.invitedUsers.length, 1);
  assert.equal(myInvOverview.data.invitedUsers[0].username, 'friend_u2');

  const meRes = await reqJson(baseUrl, '/api/auth/me', { token: u1Token });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.data.stats.inviteCreatedCount, 1);
  assert.equal(meRes.data.stats.inviteUsedTotal, 1);
  assert.equal(meRes.data.stats.inviteQuotaRemaining, 1);
  assert.equal(meRes.data.policy.registrationMode, 'invite_or_approval');
});

test('门禁UMS-5：个人数据管理（导出/导入合并/密码确认清数据/密码确认自注销保护唯一管理员）与改密踢他端/下线其他设备', async (t) => {
  const workDir = createIsolatedTempDir('ums-self-service');
  const dbPath = join(workDir, 'ums-self-service.db');
  const app = await startUmsServer({ dbPath });
  const { baseUrl } = app;

  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true });
  });

  const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  });
  const adminToken = adminLogin.data.token;

  const reg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'self_user', email: 'self@test.com', password: 'Password123', displayName: '自理易友' }
  });
  const tok1 = reg.data.token;

  // 创建 2 个额外设备会话
  const dev2 = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'self_user', password: 'Password123', deviceLabel: 'Phone-Dev' }
  });
  const dev3 = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'self_user', password: 'Password123', deviceLabel: 'Tablet-Dev' }
  });
  assert.equal((await reqJson(baseUrl, '/api/auth/sessions', { token: tok1 })).data.items.length, 3);

  // 一键下线其他设备（revoke-others）
  const revOthers = await reqJson(baseUrl, '/api/auth/sessions/revoke-others', {
    method: 'POST',
    token: tok1
  });
  assert.equal(revOthers.status, 200);
  assert.equal(revOthers.data.revokedCount, 2);
  assert.equal((await reqJson(baseUrl, '/api/auth/sessions', { token: dev2.data.token })).status, 401);
  assert.equal((await reqJson(baseUrl, '/api/auth/sessions', { token: dev3.data.token })).status, 401);

  // 再登录一台设备，随后通过 PUT /api/auth/profile 修改密码 + bio + revokeOtherSessions=true
  const dev4 = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'self_user', password: 'Password123', deviceLabel: 'Pad-Dev' }
  });
  const profRes = await reqJson(baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token: tok1,
    body: {
      bio: '研究《增删卜易》与天文节气',
      currentPassword: 'Password123',
      newPassword: 'NewPassword456',
      revokeOtherSessions: true
    }
  });
  assert.equal(profRes.status, 200);
  assert.equal(profRes.data.user.bio, '研究《增删卜易》与天文节气');
  assert.equal(profRes.data.revokedOtherCount, 1);
  assert.equal((await reqJson(baseUrl, '/api/auth/sessions', { token: dev4.data.token })).status, 401);

  // 写入卦录 + 验卦 → 导出 → 错密清数据被拒 → 正密清数据 → 导入合并恢复
  const cast = await reqJson(baseUrl, '/api/divine', {
    method: 'POST',
    token: tok1,
    body: { mode: 'liuyao', method: 'manual', lines: [8, 6, 7, 7, 7, 7], question: '自理导出恢复卦' }
  });
  const chartId = cast.data.chartId;
  await reqJson(baseUrl, `/api/readings/${chartId}/verify`, {
    method: 'PUT',
    token: tok1,
    body: { outcome: 'accurate', accuracyScore: 5, actualEvent: '按期应验' }
  });

  const exported = await reqJson(baseUrl, '/api/account/export', { token: tok1 });
  assert.equal(exported.status, 200);
  assert.equal(exported.data.readings.length, 1);

  const badClear = await reqJson(baseUrl, '/api/account/clear-data', {
    method: 'POST',
    token: tok1,
    body: { password: 'WrongPassword' }
  });
  assert.equal(badClear.status, 400);

  const okClear = await reqJson(baseUrl, '/api/account/clear-data', {
    method: 'POST',
    token: tok1,
    body: { password: 'NewPassword456', includeStrategies: false }
  });
  assert.equal(okClear.status, 200);
  assert.equal(okClear.data.cleared.readings, 1);
  assert.equal((await reqJson(baseUrl, '/api/readings', { token: tok1 })).data.total, 0);

  const restored = await reqJson(baseUrl, '/api/account/import', {
    method: 'POST',
    token: tok1,
    body: exported.data
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.imported.readings, 1);
  assert.equal(restored.data.imported.verifications, 1);
  assert.equal((await reqJson(baseUrl, '/api/readings', { token: tok1 })).data.total, 1);

  // 唯一管理员尝试自注销必须被拦截保护
  const adminSelfDel = await reqJson(baseUrl, '/api/account', {
    method: 'DELETE',
    token: adminToken,
    body: { password: 'admin123456' }
  });
  assert.equal(adminSelfDel.status, 400);

  // 普通用户错密自注销被拒，正确密码自注销成功且令牌立即失效
  const badSelfDel = await reqJson(baseUrl, '/api/account', {
    method: 'DELETE',
    token: tok1,
    body: { password: 'WrongPassword' }
  });
  assert.equal(badSelfDel.status, 400);

  const okSelfDel = await reqJson(baseUrl, '/api/account', {
    method: 'DELETE',
    token: tok1,
    body: { password: 'NewPassword456' }
  });
  assert.equal(okSelfDel.status, 200);
  assert.equal(okSelfDel.data.deleted, true);
  assert.equal((await reqJson(baseUrl, '/api/auth/me', { token: tok1 })).data.authenticated, false);
  assert.equal((await reqJson(baseUrl, '/api/auth/sessions', { token: tok1 })).status, 401);
});

test('门禁UMS-6：管理员用户数据治理、全部新审计事件落库、同步引擎待审核连接与 CLI 新命令', async (t) => {
  const workDir = createIsolatedTempDir('ums-governance');
  const dbPath = join(workDir, 'ums-governance.db');
  const localSyncDbPath = join(workDir, 'desktop-sync.db');
  const app = await startUmsServer({ dbPath });
  const { baseUrl } = app;

  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    cleanupDbFiles(localSyncDbPath);
    rmSync(workDir, { recursive: true, force: true });
  });

  const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  });
  const adminToken = adminLogin.data.token;

  // 创建邀请链：admin 邀请 alice，alice 邀请 bob
  const invForAlice = await reqJson(baseUrl, '/api/admin/invites', {
    method: 'POST',
    token: adminToken,
    body: { count: 1, prefix: 'GOV', maxUses: 1, autoApprove: true }
  });
  const aliceReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'gov_alice', email: 'alice@test.com', password: 'Password123', inviteCode: invForAlice.data.invite.code }
  });
  const aliceId = aliceReg.data.user.id;
  const aliceToken = aliceReg.data.token;

  // 普通用户越权访问全部新管理员接口必须返回 403
  for (const [method, path] of [
    ['GET', '/api/admin/settings'],
    ['PUT', '/api/admin/settings'],
    ['GET', '/api/admin/reviews'],
    ['GET', '/api/admin/invites'],
    ['POST', '/api/admin/invites'],
    ['POST', '/api/admin/users/batch-action'],
    ['DELETE', `/api/admin/users/${aliceId}/sessions`],
    ['GET', `/api/admin/users/${aliceId}/export`],
    ['POST', '/api/admin/readings/batch-delete'],
    ['POST', '/api/admin/readings/export']
  ]) {
    const r = await reqJson(baseUrl, path, { method, token: aliceToken, body: method !== 'GET' ? {} : undefined });
    assert.equal(r.status, 403, `普通用户访问 ${method} ${path} 必须被 RBAC 拦截为 403`);
  }

  const aliceInv = await reqJson(baseUrl, '/api/account/invites', {
    method: 'POST',
    token: aliceToken,
    body: { maxUses: 1, note: '邀请 bob' }
  });
  const bobReg = await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'gov_bob', password: 'Password123', inviteCode: aliceInv.data.invite.code }
  });
  assert.equal(bobReg.status, 200);

  // alice 起 2 卦
  const c1 = await reqJson(baseUrl, '/api/divine', {
    method: 'POST',
    token: aliceToken,
    body: { mode: 'liuyao', method: 'manual', lines: [7, 8, 9, 7, 8, 7], question: '治理样本1' }
  });
  const c2 = await reqJson(baseUrl, '/api/divine', {
    method: 'POST',
    token: aliceToken,
    body: { mode: 'meihua', method: 'numbers', numbers: [3, 8], question: '治理样本2' }
  });

  // 1. 管理员单用户详情（sessions / inviter / invitedUsers / invitations）
  const detail = await reqJson(baseUrl, `/api/admin/users/${aliceId}/data`, { token: adminToken });
  assert.equal(detail.status, 200);
  assert.ok(Array.isArray(detail.data.sessions) && detail.data.sessions.length >= 1);
  assert.equal(detail.data.inviter?.username, 'admin');
  assert.equal(detail.data.invitedUsers.length, 1);
  assert.equal(detail.data.invitedUsers[0].username, 'gov_bob');
  assert.equal(detail.data.invitations.length, 1);

  // 2. 单用户导出
  const userExport = await reqJson(baseUrl, `/api/admin/users/${aliceId}/export`, { token: adminToken });
  assert.equal(userExport.status, 200);
  assert.ok(String(userExport.headers.get('content-disposition')).includes('attachment;'));
  assert.equal(userExport.data.readings.length, 2);

  // 3. 按用户 / 按指定 chartIds 筛选导出卦录 + 批量删除卦录
  const exportByUser = await reqJson(baseUrl, '/api/admin/readings/export', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [aliceId] }
  });
  assert.equal(exportByUser.status, 200);
  assert.equal(exportByUser.data.total, 2);

  const filteredExport = await reqJson(baseUrl, '/api/admin/readings/export', {
    method: 'POST',
    token: adminToken,
    body: { userIds: [aliceId], chartIds: [c1.data.chartId] }
  });
  assert.equal(filteredExport.status, 200);
  assert.equal(filteredExport.data.total, 1);
  assert.equal(filteredExport.data.items[0].chartId, c1.data.chartId);

  const batchDel = await reqJson(baseUrl, '/api/admin/readings/batch-delete', {
    method: 'POST',
    token: adminToken,
    body: { items: [{ chartId: c1.data.chartId, ownerId: aliceId }] }
  });
  assert.equal(batchDel.status, 200);
  assert.equal(batchDel.data.deletedCount, 1);

  // 4. 管理员清理单用户剩余数据 + 强踢单用户全部会话
  assert.equal((await reqJson(baseUrl, '/api/readings', { token: aliceToken })).data.total, 1);
  const clearUser = await reqJson(baseUrl, `/api/admin/users/${aliceId}/data?includeStrategies=1`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(clearUser.status, 200);
  assert.ok(clearUser.data.cleared.readings >= 1);
  assert.equal((await reqJson(baseUrl, '/api/readings', { token: aliceToken })).data.total, 0);
  assert.equal(c2.data.chartId.length > 0, true);

  const kickSessions = await reqJson(baseUrl, `/api/admin/users/${aliceId}/sessions`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(kickSessions.status, 200);
  assert.equal(kickSessions.data.revokedCount, 1);
  assert.equal((await reqJson(baseUrl, '/api/auth/me', { token: aliceToken })).data.authenticated, false);
  assert.equal((await reqJson(baseUrl, '/api/auth/sessions', { token: aliceToken })).status, 401);

  // 5. connectRemoteAccount 携带 inviteCode / registerNote 与远程 pendingApproval 优雅返回
  await reqJson(baseUrl, '/api/admin/settings', {
    method: 'PUT',
    token: adminToken,
    body: { registrationMode: 'invite_or_approval', requireReasonOnApproval: true }
  });
  const localSyncDb = createDatabase(localSyncDbPath);
  try {
    const pendingSync = await connectRemoteAccount(localSyncDb, {
      remoteUrl: baseUrl,
      mode: 'register',
      username: 'sync_pending_u',
      password: 'Password123',
      registerNote: '桌面客户端提交审核申请'
    });
    assert.equal(pendingSync.ok, true);
    assert.equal(pendingSync.connected, false);
    assert.equal(pendingSync.pendingApproval, true);
    assert.equal(pendingSync.user.status, 'pending');

    const fastSyncInv = await reqJson(baseUrl, '/api/admin/invites', {
      method: 'POST',
      token: adminToken,
      body: { count: 1, prefix: 'SYNC', maxUses: 1, autoApprove: true }
    });
    const directSync = await connectRemoteAccount(localSyncDb, {
      remoteUrl: baseUrl,
      mode: 'register',
      username: 'sync_invited_u',
      password: 'Password123',
      inviteCode: fastSyncInv.data.invite.code,
      registerNote: '桌面受邀直通'
    });
    assert.equal(directSync.ok, true);
    assert.equal(directSync.connected, true);
    assert.equal(Boolean(directSync.pendingApproval), false);
  } finally {
    localSyncDb.close();
  }

  // 6. 触发剩余审计事件并核验全部新审计事件落库
  const extraInv = await reqJson(baseUrl, '/api/admin/invites', {
    method: 'POST',
    token: adminToken,
    body: { count: 1, prefix: 'AUD', maxUses: 1 }
  });
  await reqJson(baseUrl, `/api/admin/invites/${extraInv.data.invite.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { note: '审计更新备注' }
  });
  await reqJson(baseUrl, `/api/admin/invites/${extraInv.data.invite.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { status: 'revoked' }
  });
  await reqJson(baseUrl, `/api/admin/invites/${extraInv.data.invite.id}`, {
    method: 'DELETE',
    token: adminToken
  });

  const pendingReviewList = await reqJson(baseUrl, '/api/admin/reviews?status=pending', { token: adminToken });
  const pendingSyncId = pendingReviewList.data.items.find((u) => u.username === 'sync_pending_u')?.id;
  assert.ok(pendingSyncId);
  await reqJson(baseUrl, `/api/admin/users/${pendingSyncId}/reject`, {
    method: 'POST',
    token: adminToken,
    body: { reviewNote: '审计驳回测试' }
  });
  await reqJson(baseUrl, `/api/admin/users/${pendingSyncId}/approve`, {
    method: 'POST',
    token: adminToken,
    body: { reviewNote: '审计通过测试' }
  });

  const bobLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'gov_bob', password: 'Password123' }
  });
  const bobTok = bobLogin.data.token;
  await reqJson(baseUrl, '/api/auth/sessions/revoke-others', { method: 'POST', token: bobTok });
  const bobExp = await reqJson(baseUrl, '/api/account/export', { token: bobTok });
  await reqJson(baseUrl, '/api/account/import', { method: 'POST', token: bobTok, body: bobExp.data });
  await reqJson(baseUrl, '/api/account/clear-data', { method: 'POST', token: bobTok, body: { password: 'Password123' } });
  await reqJson(baseUrl, '/api/account', { method: 'DELETE', token: bobTok, body: { password: 'Password123' } });

  const audits = await reqJson(baseUrl, '/api/admin/audit-logs?limit=200', { token: adminToken });
  assert.equal(audits.status, 200);
  const actions = new Set(audits.data.items.map((item) => item.action));
  for (const expectedAction of [
    'auth.register_pending',
    'auth.sessions_revoke_others',
    'account.import',
    'account.clear_data',
    'account.self_delete',
    'admin.settings_update',
    'admin.user_approve',
    'admin.user_reject',
    'admin.user_sessions_revoke',
    'admin.user_export',
    'admin.user_data_clear',
    'admin.reading_batch_delete',
    'admin.readings_export',
    'invite.create',
    'invite.update',
    'invite.revoke',
    'invite.delete',
    'invite.redeem'
  ]) {
    assert.ok(actions.has(expectedAction), `审计日志缺少预期事件: ${expectedAction}`);
  }

  // 7. CLI --create-invite 与 --list-pending-users 闭环验证
  await reqJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'cli_pending_u', password: 'Password123', registerNote: 'CLI 列表待审用户' }
  });
  const cliInvOut = execFileSync(
    process.execPath,
    [CLI_PATH, '--db', dbPath, '--create-invite', '2', '--prefix', 'CLI', '--format', 'json'],
    { encoding: 'utf8' }
  );
  const cliInvJson = JSON.parse(cliInvOut);
  assert.equal(cliInvJson.ok, true);
  assert.equal(cliInvJson.items.length, 2);
  assert.ok(cliInvJson.items[0].code.startsWith('CLI-'));

  const cliPendingOut = execFileSync(
    process.execPath,
    [CLI_PATH, '--db', dbPath, '--list-pending-users', '--format', 'json'],
    { encoding: 'utf8' }
  );
  const cliPendingJson = JSON.parse(cliPendingOut);
  assert.equal(cliPendingJson.ok, true);
  assert.ok(cliPendingJson.pendingCount >= 1);
  assert.ok(cliPendingJson.items.some((u) => u.username === 'cli_pending_u'));
});
