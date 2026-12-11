import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, hashToken, verifyPassword } from '../src/auth/auth.mjs';
import { createAppServer } from '../src/server.mjs';
import { randomUUID } from 'node:crypto';
import { divine } from '../src/core/divine.mjs';
import { formatAiConfigRow } from '../src/db/schema.mjs';
import {
  detectHarnesses,
  installSkillToHarnesses,
  uninstallSkillFromHarness
} from '../src/installer/harness-installer.mjs';

process.env.YIJING_MASTER_KEY = randomUUID();
process.env.YIJING_ADMIN_PASSWORD = randomUUID();

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const WORKSPACE_TEMP_PARENT = resolve(PROJECT_ROOT, '..', 'temp');

/**
 * 创建测试专属隔离临时目录（优先落在工作区 temp/verifier-p5，CI 无上层 temp 时回退系统临时目录）。
 *
 * @param {string} prefix 目录前缀
 * @returns {string} 新建隔离临时目录绝对路径
 */
function createIsolatedTempDir(prefix) {
  const baseDir = existsSync(WORKSPACE_TEMP_PARENT)
    ? join(WORKSPACE_TEMP_PARENT, 'verifier-p5')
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
 * 发送 JSON HTTP 请求并返回状态码、解析后的 JSON 数据与响应头。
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
 * @param {{ dbPath: string, runtimeMode?: 'local-app'|'cloud-server' }} options 服务配置
 * @returns {Promise<{ server: import('node:http').Server, baseUrl: string, port: number, close: () => Promise<void> }>} 运行句柄
 */
async function startEphemeralServer({ dbPath, runtimeMode = 'local-app' }) {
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

test('门禁1A：账号安全哈希、登录登出改密与多用户严格隔离', async (t) => {
  const workDir = createIsolatedTempDir('gate1-auth');
  const dbPath = join(workDir, 'auth-isolation.db');
  const app = await startEphemeralServer({ dbPath, runtimeMode: 'local-app' });
  const baseUrl = app.baseUrl;
  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 1. 密码哈希独立单元验证
  const hash1 = hashPassword('YiJing#2026!');
  const hash2 = hashPassword('YiJing#2026!');
  assert.match(hash1, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.notEqual(hash1, hash2, '相同明文密码应使用不同随机盐');
  assert.equal(verifyPassword('YiJing#2026!', hash1), true);
  assert.equal(verifyPassword('Wrong#2026!', hash1), false);

  // 2. 注册校验：短密码拒绝、正常注册、重名拒绝、重邮箱拒绝
  const badPwd = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'alice', password: '123' }
  });
  assert.equal(badPwd.status, 400);

  const regA = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'alice', email: 'alice@yijing.local', password: 'AlicePassword#1', displayName: '甲木居士' }
  });
  assert.equal(regA.status, 200);
  assert.equal(regA.data.ok, true);
  assert.ok(regA.data.token && regA.data.token.length >= 64);
  assert.equal(regA.data.user.username, 'alice');
  assert.equal(regA.data.user.displayName, '甲木居士');
  assert.ok(regA.headers.get('set-cookie')?.includes('yijing_session='), '注册应下发 HttpOnly 会话 Cookie');

  const dupUser = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'alice', password: 'AnotherPassword#1' }
  });
  assert.equal(dupUser.status, 409, '重复用户名必须拒绝');

  const dupEmail = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'alice2', email: 'alice@yijing.local', password: 'AnotherPassword#1' }
  });
  assert.equal(dupEmail.status, 409, '重复邮箱必须拒绝');

  const badLogin = await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'alice', password: 'WrongPassword#1' }
  });
  assert.equal(badLogin.status, 401, '错误密码必须返回 401');

  // 3. 直查底层 SQLite：验证密码非明文 scrypt$ 哈希、会话仅存 SHA-256 摘要
  const rawDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const userRow = rawDb.prepare('SELECT username, password_hash FROM users WHERE username = ?').get('alice');
    assert.ok(userRow.password_hash.startsWith('scrypt$'), '数据库必须存 scrypt$ 加盐哈希');
    assert.ok(!userRow.password_hash.includes('AlicePassword#1'), '数据库严禁存储明文密码');

    const sessRows = rawDb.prepare('SELECT token_hash FROM sessions WHERE user_id = ?').all(regA.data.user.id);
    assert.equal(sessRows.length, 1);
    assert.equal(sessRows[0].token_hash, hashToken(regA.data.token), 'sessions 表必须仅存 Token 的 SHA-256 哈希');
    assert.notEqual(sessRows[0].token_hash, regA.data.token, 'sessions 表严禁存明文 Token');
  } finally {
    rawDb.close();
  }

  // 4. 注册用户 B 并验证 A/B 数据完全隔离（卦录、验卦、独立 v1/v2 策略、同名 AI 配置）
  const regB = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'bob', email: 'bob@yijing.local', password: 'BobPassword#2', displayName: '乙木道人' }
  });
  assert.equal(regB.status, 200);
  const tokenA = regA.data.token;
  const tokenB = regB.data.token;

  const stratA1 = await requestJson(baseUrl, '/api/strategy/versions', { token: tokenA });
  const stratB1 = await requestJson(baseUrl, '/api/strategy/versions', { token: tokenB });
  assert.equal(stratA1.data.versions.length, 1);
  assert.equal(stratB1.data.versions.length, 1);
  assert.equal(stratA1.data.versions[0].version, 1);
  assert.equal(stratB1.data.versions[0].version, 1);
  assert.notEqual(stratA1.data.versions[0].id, stratB1.data.versions[0].id, 'A/B 应各自拥有独立 v1 策略记录');

  // A/B 各自演进独立 v2 策略，互不冲突也互不影响
  const evolveA = await requestJson(baseUrl, '/api/strategy/current', {
    method: 'PUT',
    token: tokenA,
    body: { patch: { liuyaoWeights: { xunkongPenalty: 1.5 } } }
  });
  const evolveB = await requestJson(baseUrl, '/api/strategy/current', {
    method: 'PUT',
    token: tokenB,
    body: { patch: { liuyaoWeights: { xunkongPenalty: 0.8 } } }
  });
  assert.equal(evolveA.status, 200);
  assert.equal(evolveB.status, 200);
  assert.equal(evolveA.data.strategy.version, 2);
  assert.equal(evolveB.data.strategy.version, 2);
  assert.equal(evolveA.data.strategy.config.liuyaoWeights.xunkongPenalty, 1.5);
  assert.equal(evolveB.data.strategy.config.liuyaoWeights.xunkongPenalty, 0.8);

  const cfgA = await requestJson(baseUrl, '/api/ai/configs', {
    method: 'POST',
    token: tokenA,
    body: { name: '共享同名配置', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-alice-only', model: 'gpt-4.1', isActive: true }
  });
  assert.equal(cfgA.status, 200);
  const cfgB = await requestJson(baseUrl, '/api/ai/configs', {
    method: 'POST',
    token: tokenB,
    body: { name: '共享同名配置', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-bob-only', model: 'deepseek-chat', isActive: true }
  });
  assert.equal(cfgB.status, 200, '不同用户创建同名 AI 配置不应冲突');

  const listCfgA = await requestJson(baseUrl, '/api/ai/configs', { token: tokenA });
  const listCfgB = await requestJson(baseUrl, '/api/ai/configs', { token: tokenB });
  assert.equal(listCfgA.data.configs.length, 1);
  assert.equal(listCfgA.data.configs[0].model, 'gpt-4.1');
  assert.equal(listCfgB.data.configs.length, 1);
  assert.equal(listCfgB.data.configs[0].model, 'deepseek-chat');

  const castA = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    token: tokenA,
    body: { mode: 'liuyao', method: 'manual', lines: [8, 6, 7, 7, 7, 7], question: 'Alice 私密求财卦', category: 'wealth' }
  });
  assert.equal(castA.status, 200);
  const chartIdA = castA.data.chartId;

  const listB = await requestJson(baseUrl, '/api/readings', { token: tokenB });
  assert.equal(listB.data.items.length, 0, '用户 B 列表绝不可见用户 A 卦录');

  const getAbyB = await requestJson(baseUrl, `/api/readings/${encodeURIComponent(chartIdA)}`, { token: tokenB });
  assert.equal(getAbyB.status, 404, '用户 B 按 ID 读取 A 卦录必须 404');

  const verifyAbyB = await requestJson(baseUrl, `/api/readings/${encodeURIComponent(chartIdA)}/verify`, {
    method: 'PUT',
    token: tokenB,
    body: { outcome: 'accurate', accuracyScore: 5, actualEvent: '越权验卦尝试' }
  });
  assert.notEqual(verifyAbyB.status, 200, '用户 B 绝不可篡改 A 的验卦');

  const delAbyB = await requestJson(baseUrl, `/api/readings/${encodeURIComponent(chartIdA)}`, {
    method: 'DELETE',
    token: tokenB
  });
  assert.equal(delAbyB.status, 404, '用户 B 绝不可删除 A 的卦录');

  // 确认 A 的卦录完好存在
  const getAbyA = await requestJson(baseUrl, `/api/readings/${encodeURIComponent(chartIdA)}`, { token: tokenA });
  assert.equal(getAbyA.status, 200);
  assert.equal(getAbyA.data.reading.question, 'Alice 私密求财卦');

  // 5. 修改资料与密码，以及登出后旧 Token 彻底失效
  const updProfile = await requestJson(baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token: tokenA,
    body: {
      displayName: '甲木宗师',
      currentPassword: 'AlicePassword#1',
      newPassword: 'AliceNewPassword#9'
    }
  });
  assert.equal(updProfile.status, 200);
  assert.equal(updProfile.data.user.displayName, '甲木宗师');

  const oldPwdLogin = await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'alice', password: 'AlicePassword#1' }
  });
  assert.equal(oldPwdLogin.status, 401, '改密后旧密码应失效');

  const newPwdLogin = await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'alice@yijing.local', password: 'AliceNewPassword#9' }
  });
  assert.equal(newPwdLogin.status, 200);

  const logoutRes = await requestJson(baseUrl, '/api/auth/logout', { method: 'POST', token: tokenA });
  assert.equal(logoutRes.status, 200);

  const meAfterLogout = await requestJson(baseUrl, '/api/auth/me', { token: tokenA });
  assert.equal(meAfterLogout.data.authenticated, false, '登出后原 Token 必须立即失效');

  const profileAfterLogout = await requestJson(baseUrl, '/api/auth/profile', {
    method: 'PUT',
    token: tokenA,
    body: { displayName: '不应生效' }
  });
  assert.equal(profileAfterLogout.status, 401, '失效 Token 访问受保护资料修改接口必须 401');
});

test('门禁1B：claimLocalData 将本地离线卦录与配置安全合并入账号', async (t) => {
  const workDir = createIsolatedTempDir('gate1-claim');
  const dbPath = join(workDir, 'claim.db');
  const app = await startEphemeralServer({ dbPath, runtimeMode: 'local-app' });
  const baseUrl = app.baseUrl;
  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 未登录在 local 空间起 2 卦 + 1 验卦 + 1 AI 配置
  const localCast1 = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    body: { mode: 'liuyao', method: 'manual', lines: [7, 7, 7, 7, 7, 7], question: '本地合并测试卦1', category: 'career' }
  });
  const localCast2 = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    body: { mode: 'meihua', method: 'numbers', numbers: [2, 5, 3], question: '本地合并测试卦2', category: 'wealth' }
  });
  assert.equal(localCast1.status, 200);
  assert.equal(localCast2.status, 200);

  await requestJson(baseUrl, `/api/readings/${encodeURIComponent(localCast1.data.chartId)}/verify`, {
    method: 'PUT',
    body: { outcome: 'accurate', accuracyScore: 5, actualEvent: '已应验' }
  });
  await requestJson(baseUrl, '/api/ai/configs', {
    method: 'POST',
    body: { name: '本地预设模型', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-local-claim', model: 'gpt-4.1', isActive: true }
  });

  // 注册并勾选 claimLocalData: true
  const reg = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'claimer', password: 'ClaimPassword#1', claimLocalData: true }
  });
  assert.equal(reg.status, 200);
  assert.equal(reg.data.claimed.readings, 2);
  assert.equal(reg.data.claimed.verifications, 1);
  assert.equal(reg.data.claimed.aiConfigs, 1);

  const userReadings = await requestJson(baseUrl, '/api/readings', { token: reg.data.token });
  assert.equal(userReadings.data.items.length, 2, '账号应完整承接本地 2 卦');

  const anonReadings = await requestJson(baseUrl, '/api/readings');
  assert.equal(anonReadings.data.items.length, 0, '本地卦录已迁移归属至账号');

  // 未登录再起 1 卦，登录勾选 claimLocalData: true 再次安全并入
  const localCast3 = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    body: { mode: 'zhouyi', method: 'manual', lines: [8, 8, 8, 8, 8, 8], question: '登录合并测试卦3', category: 'study' }
  });
  assert.equal(localCast3.status, 200);

  const loginClaim = await requestJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'claimer', password: 'ClaimPassword#1', claimLocalData: true }
  });
  assert.equal(loginClaim.status, 200);
  assert.equal(loginClaim.data.claimed.readings, 1);

  const userReadingsAfter = await requestJson(baseUrl, '/api/readings', { token: loginClaim.data.token });
  assert.equal(userReadingsAfter.data.items.length, 3);
});

test('门禁1C：POST /api/sync/merge LWW 合并、软删除墓碑传播与 API 密钥加密同步', async (t) => {
  const workDir = createIsolatedTempDir('gate1-merge');
  const dbPath = join(workDir, 'merge.db');
  const app = await startEphemeralServer({ dbPath, runtimeMode: 'cloud-server' });
  const baseUrl = app.baseUrl;
  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 未登录拒绝合并
  const unauthMerge = await requestJson(baseUrl, '/api/sync/merge', { method: 'POST', body: { items: {} } });
  assert.equal(unauthMerge.status, 401);

  const reg = await requestJson(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'merger', password: 'MergePassword#1' }
  });
  const token = reg.data.token;

  // 服务端先起 R1、R2 与 1 个含明文密钥的 AI 配置
  const r1 = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    token,
    body: { mode: 'liuyao', method: 'manual', lines: [7, 8, 7, 8, 7, 8], question: '服务端原问题R1', category: 'career' }
  });
  const r2 = await requestJson(baseUrl, '/api/divine', {
    method: 'POST',
    token,
    body: { mode: 'liuyao', method: 'manual', lines: [8, 7, 8, 7, 8, 7], question: '服务端较新问题R2', category: 'wealth' }
  });
  await requestJson(baseUrl, '/api/ai/configs', {
    method: 'POST',
    token,
    body: {
      name: 'ServerSecretCfg',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-server-must-not-leak-999',
      model: 'gpt-4.1',
      contextWindow: 1048576,
      maxOutputTokens: 16384,
      reasoningEffort: 'medium',
      isActive: true
    }
  });

  // 构造客户端离线新卦 R3 + R1 更新(较新时间戳) + R2 过时更新(较旧时间戳) + 客户端含明文密钥配置 + AI 对话
  const r3Chart = divine({ mode: 'meihua', method: 'numbers', numbers: [3, 6, 2], question: '客户端离线新卦R3' });
  const futureTs = '2099-01-01T00:00:00.000Z';
  const staleTs = '2000-01-01T00:00:00.000Z';

  const merge1 = await requestJson(baseUrl, '/api/sync/merge', {
    method: 'POST',
    token,
    body: {
      since: null,
      syncAiKeys: true,
      items: {
        readings: [
          {
            chartId: r3Chart.chartId,
            createdAt: r3Chart.createdAt,
            updatedAt: '2026-12-09T10:00:00.000Z',
            deletedAt: null,
            mode: 'meihua',
            method: 'numbers',
            question: '客户端离线新卦R3',
            categoryId: 'general',
            categoryName: '综合占断',
            benName: r3Chart.hexagrams.ben.fullName,
            bianName: r3Chart.hexagrams.bian?.fullName || '',
            chart: r3Chart,
            ruleSummary: '客户端规则概要'
          },
          {
            chartId: r1.data.chartId,
            createdAt: r1.data.createdAt,
            updatedAt: futureTs,
            deletedAt: null,
            mode: 'liuyao',
            method: 'manual',
            question: '客户端LWW覆盖R1',
            categoryId: 'career',
            categoryName: '功名事业',
            benName: r1.data.hexagrams.ben.fullName,
            bianName: r1.data.hexagrams.bian?.fullName || '',
            chart: { ...r1.data, question: '客户端LWW覆盖R1' }
          },
          {
            chartId: r2.data.chartId,
            createdAt: r2.data.createdAt,
            updatedAt: staleTs,
            deletedAt: null,
            mode: 'liuyao',
            method: 'manual',
            question: '客户端过时版本不应覆盖R2',
            categoryId: 'wealth',
            categoryName: '求财经营',
            benName: r2.data.hexagrams.ben.fullName,
            bianName: r2.data.hexagrams.bian?.fullName || '',
            chart: { ...r2.data, question: '客户端过时版本不应覆盖R2' }
          }
        ],
        interpretations: [
          {
            clientUid: 'interp-dedup-uid-001',
            chartId: r3Chart.chartId,
            role: 'assistant',
            content: '客户端同步解卦正文',
            providerName: 'openai',
            model: 'gpt-4.1',
            createdAt: '2026-12-09T10:01:00.000Z'
          }
        ],
        aiConfigs: [
          {
            name: 'ClientSecretCfg',
            provider: 'anthropic',
            baseUrl: 'https://api.anthropic.com/v1',
            apiKey: 'sk-client-must-not-upload-888',
            model: 'claude-sonnet-4-5',
            contextWindow: 200000,
            maxOutputTokens: 8192,
            reasoningEffort: 'auto',
            updatedAt: '2026-12-09T10:02:00.000Z',
            deletedAt: null
          }
        ]
      }
    }
  });
  assert.equal(merge1.status, 200);
  assert.equal(merge1.data.ok, true);
  assert.ok(merge1.data.serverTime);

  // LWW 结果断言
  const r1After = await requestJson(baseUrl, `/api/readings/${encodeURIComponent(r1.data.chartId)}`, { token });
  assert.equal(r1After.data.reading.question, '客户端LWW覆盖R1', '较新客户端更新应覆盖服务端 R1');

  const r2After = await requestJson(baseUrl, `/api/readings/${encodeURIComponent(r2.data.chartId)}`, { token });
  assert.equal(r2After.data.reading.question, '服务端较新问题R2', '过时客户端更新不可覆盖服务端 R2');
  const returnedR2 = merge1.data.changes.readings.find((item) => item.chartId === r2.data.chartId);
  assert.ok(returnedR2 && returnedR2.question === '服务端较新问题R2', '服务端胜出记录必须通过 changes 回传收敛');

  // 同步会带上 API Key：传输明文，服务端落库时再加密
  const returnedServerCfg = merge1.data.changes.aiConfigs.find((c) => c.name === 'ServerSecretCfg');
  assert.ok(returnedServerCfg, '应下发服务端 AI 配置');
  assert.equal(typeof returnedServerCfg.apiKey, 'string');
  assert.ok(returnedServerCfg.apiKey.length > 0, '同步应下发 API Key');
  assert.equal(returnedServerCfg.apiKey.startsWith('enc:v1:'), false, '下发的是明文密钥，不是本机密文');
  assert.equal(returnedServerCfg.model, 'gpt-4.1');

  const rawDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const clientCfgRow = rawDb.prepare('SELECT api_key, model FROM ai_configs WHERE owner_id = ? AND name = ?').get(reg.data.user.id, 'ClientSecretCfg');
    assert.equal(clientCfgRow.model, 'claude-sonnet-4-5');
    assert.ok(clientCfgRow.api_key.startsWith('enc:v1:'), '同步来的 API Key 必须加密落库');
    assert.ok(formatAiConfigRow(clientCfgRow, true).apiKey.length > 0, '落库的密钥应可解密');
  } finally {
    rawDb.close();
  }

  // 两端 updatedAt 相同时也要更新 Key（升级后补 Key 的关键路径）
  const seedDb = new DatabaseSync(dbPath, { readOnly: true });
  let currentKey = '';
  try {
    currentKey = formatAiConfigRow(
      seedDb.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(reg.data.user.id, 'ServerSecretCfg'),
      true
    ).apiKey;
  } finally {
    seedDb.close();
  }
  const equalTsKey = `${currentKey}-tie`;
  const equalMerge = await requestJson(baseUrl, '/api/sync/merge', {
    method: 'POST',
    token,
    body: {
      since: null,
      items: {
        aiConfigs: [{
          name: 'ServerSecretCfg',
          provider: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: equalTsKey,
          model: 'gpt-4.1',
          updatedAt: returnedServerCfg.updatedAt,
          createdAt: returnedServerCfg.createdAt,
          deletedAt: null
        }]
      }
    }
  });
  assert.equal(equalMerge.status, 200);
  const rawDb2 = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = rawDb2.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(reg.data.user.id, 'ServerSecretCfg');
    assert.equal(formatAiConfigRow(row, true).apiKey, equalTsKey, '时间戳相同的配置也必须更新 Key');
  } finally {
    rawDb2.close();
  }

  // 重复推送相同 clientUid 应幂等去重
  const dupInterp = await requestJson(baseUrl, '/api/sync/merge', {
    method: 'POST',
    token,
    body: {
      since: merge1.data.serverTime,
      items: {
        interpretations: [
          {
            clientUid: 'interp-dedup-uid-001',
            chartId: r3Chart.chartId,
            role: 'assistant',
            content: '客户端同步解卦正文',
            providerName: 'openai',
            model: 'gpt-4.1',
            createdAt: '2026-12-09T10:01:00.000Z'
          }
        ]
      }
    }
  });
  assert.equal(dupInterp.status, 200);
  const r3Detail = await requestJson(baseUrl, `/api/readings/${encodeURIComponent(r3Chart.chartId)}`, { token });
  assert.equal(r3Detail.data.interpretations.length, 1, '相同 clientUid 解读应幂等去重不重复插入');

  // 软删除墓碑双向传播：服务端删 R1 → 客户端拉到 deletedAt；客户端发 R3 墓碑 → 服务端隐藏 R3
  const sinceBeforeDel = dupInterp.data.serverTime;
  const delR1 = await requestJson(baseUrl, `/api/readings/${encodeURIComponent(r1.data.chartId)}`, {
    method: 'DELETE',
    token
  });
  assert.equal(delR1.status, 200);

  const tombMerge = await requestJson(baseUrl, '/api/sync/merge', {
    method: 'POST',
    token,
    body: {
      since: sinceBeforeDel,
      items: {
        readings: [
          {
            chartId: r3Chart.chartId,
            createdAt: r3Chart.createdAt,
            updatedAt: '2099-02-01T00:00:00.000Z',
            deletedAt: '2099-02-01T00:00:00.000Z',
            mode: 'meihua',
            method: 'numbers',
            question: '客户端离线新卦R3',
            chart: r3Chart
          }
        ]
      }
    }
  });
  assert.equal(tombMerge.status, 200);
  const r1Tomb = tombMerge.data.changes.readings.find((r) => r.chartId === r1.data.chartId);
  assert.ok(r1Tomb && r1Tomb.deletedAt, '服务端软删除墓碑必须通过增量 changes 传播给客户端');

  const activeList = await requestJson(baseUrl, '/api/readings', { token });
  assert.equal(activeList.data.items.length, 1, 'R1 与 R3 软删除后仅剩 R2 可见');
  assert.equal(activeList.data.items[0].chartId, r2.data.chartId);

  // 全量拉取时同样带上 API Key
  const optInKeyMerge = await requestJson(baseUrl, '/api/sync/merge', {
    method: 'POST',
    token,
    body: { since: null, syncAiKeys: true, items: {} }
  });
  const cfgWithKey = optInKeyMerge.data.changes.aiConfigs.find((c) => c.name === 'ServerSecretCfg');
  assert.ok(cfgWithKey, '应下发服务端 AI 配置');
  assert.ok(typeof cfgWithKey.apiKey === 'string' && cfgWithKey.apiKey.length > 0, '同步应下发 API Key');
  assert.equal(cfgWithKey.apiKey.startsWith('enc:v1:'), false, '下发的是明文密钥');
});

test('门禁1D：本地桌面 SQLite ↔ 远程账号服务器真实跨实例双向同步', async (t) => {
  const workDir = createIsolatedTempDir('gate1-cross-instance');
  const remoteDbPath = join(workDir, 'remote-cloud.db');
  const localDbPath = join(workDir, 'local-desktop.db');

  const remoteServer = await startEphemeralServer({ dbPath: remoteDbPath, runtimeMode: 'cloud-server' });
  const localServer = await startEphemeralServer({ dbPath: localDbPath, runtimeMode: 'local-app' });
  const remoteUrl = remoteServer.baseUrl;
  const localUrl = localServer.baseUrl;

  t.after(async () => {
    await localServer.close();
    await remoteServer.close();
    cleanupDbFiles(localDbPath);
    cleanupDbFiles(remoteDbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 校验 cloud-server 与 local-app 能力边界
  const remoteMeta = await requestJson(remoteUrl, '/api/meta');
  assert.equal(remoteMeta.data.runtimeMode, 'cloud-server');
  assert.equal(remoteMeta.data.supportsLocalHarnessInstall, false);

  const localMeta = await requestJson(localUrl, '/api/meta');
  assert.equal(localMeta.data.runtimeMode, 'local-app');
  assert.equal(localMeta.data.supportsLocalHarnessInstall, true);

  // 1. 先在远程服务器注册账号
  const remoteReg = await requestJson(remoteUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'desktop_syncer', email: 'sync@yijing.local', password: 'SyncPassword#2026', displayName: '跨端易友' }
  });
  assert.equal(remoteReg.status, 200);
  const remoteToken = remoteReg.data.token;

  // 2. 在本地桌面 SQLite 离线起卦 + 验卦 + 存含密钥 AI 配置
  const localCast = await requestJson(localUrl, '/api/divine', {
    method: 'POST',
    body: { mode: 'liuyao', method: 'manual', lines: [8, 6, 7, 7, 7, 7], question: '桌面本地离线首卦', category: 'health' }
  });
  assert.equal(localCast.status, 200);
  const localChartId = localCast.data.chartId;

  const localVerify = await requestJson(localUrl, `/api/readings/${encodeURIComponent(localChartId)}/verify`, {
    method: 'PUT',
    body: { outcome: 'accurate', accuracyScore: 5, timingMatch: 'exact', actualEvent: '按期痊愈', feedbackTags: ['用神准'] }
  });
  assert.equal(localVerify.status, 200);

  await requestJson(localUrl, '/api/ai/configs', {
    method: 'POST',
    body: { name: '桌面本地AI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-desktop-local-secret', model: 'gpt-4.1', isActive: true }
  });

  // 3. 本地桌面调 POST /api/sync/connect 登录远程服务器，触发首次双向同步
  const connectRes = await requestJson(localUrl, '/api/sync/connect', {
    method: 'POST',
    body: {
      remoteUrl,
      mode: 'login',
      account: 'desktop_syncer',
      claimLocalData: true,
      password: 'SyncPassword#2026',
      syncAiKeys: true
    }
  });
  assert.equal(connectRes.status, 200);
  assert.equal(connectRes.data.ok, true);
  assert.equal(connectRes.data.connected, true);

  // 断言本地卦录与验卦已落入远程账号库，且密钥已加密同步
  const remoteReading = await requestJson(remoteUrl, `/api/readings/${encodeURIComponent(localChartId)}`, { token: remoteToken });
  assert.equal(remoteReading.status, 200, '本地离线卦应同步至远程账号库');
  assert.equal(remoteReading.data.reading.question, '桌面本地离线首卦');
  assert.equal(remoteReading.data.verification.outcome, 'accurate');
  assert.equal(remoteReading.data.verification.actualEvent, '按期痊愈');

  const remoteRawDb = new DatabaseSync(remoteDbPath, { readOnly: true });
  try {
    const syncedCfg = remoteRawDb.prepare('SELECT api_key, model FROM ai_configs WHERE owner_id = ? AND name = ?').get(remoteReg.data.user.id, '桌面本地AI');
    assert.equal(syncedCfg.model, 'gpt-4.1');
    assert.ok(syncedCfg.api_key.startsWith('enc:v1:'), '同步到远端的密钥必须加密落库');
    assert.ok(formatAiConfigRow(syncedCfg, true).apiKey.length > 0, '远端密钥应可解密');
  } finally {
    remoteRawDb.close();
  }

  // 4. 在远程服务器账号下新起一卦并验卦，再调本地 POST /api/sync/run 拉回本地 SQLite
  const remoteCast = await requestJson(remoteUrl, '/api/divine', {
    method: 'POST',
    token: remoteToken,
    body: { mode: 'meihua', method: 'numbers', numbers: [1, 8, 4], question: '远端云账号新起卦', category: 'career' }
  });
  assert.equal(remoteCast.status, 200);
  const remoteChartId = remoteCast.data.chartId;

  await requestJson(remoteUrl, `/api/readings/${encodeURIComponent(remoteChartId)}/verify`, {
    method: 'PUT',
    token: remoteToken,
    body: { outcome: 'partial', accuracyScore: 4, actualEvent: '远端阶段应验' }
  });

  const syncRun = await requestJson(localUrl, '/api/sync/run', { method: 'POST', body: {} });
  assert.equal(syncRun.status, 200);
  assert.equal(syncRun.data.ok, true);
  assert.ok(syncRun.data.stats.pulled >= 2, '应从远端拉回新卦录与对应验卦');

  const localPulled = await requestJson(localUrl, `/api/readings/${encodeURIComponent(remoteChartId)}`);
  assert.equal(localPulled.status, 200, '远端新卦必须精准拉回本地 SQLite');
  assert.equal(localPulled.data.reading.question, '远端云账号新起卦');
  assert.equal(localPulled.data.verification.outcome, 'partial');
  assert.equal(localPulled.data.verification.actualEvent, '远端阶段应验');

  // 5. 断开连接后，本地副本完好保留
  const discRes = await requestJson(localUrl, '/api/sync/disconnect', { method: 'POST', body: {} });
  assert.equal(discRes.status, 200);
  assert.equal(discRes.data.sync.connected, false);

  const localListAfterDisc = await requestJson(localUrl, '/api/readings');
  assert.equal(localListAfterDisc.data.items.length, 2, '断开同步后本地 SQLite 两份卦录应全部保留');
});

test('门禁2：本机 Harness Skill 隔离探测、一键安装、脱离自检与安全卸载（直调 + HTTP API）', async (t) => {
  const workDir = createIsolatedTempDir('gate2-harness');
  const mockHome = join(workDir, 'mock-home');
  const customDir = join(workDir, 'custom-skills-root');
  const dbPath = join(workDir, 'harness-api.db');

  // 构造 4 个模拟 Harness 目录及哨兵文件，其余目录保持不存在
  for (const rel of ['.claude', '.codex', '.agents', '.cursor']) {
    mkdirSync(join(mockHome, rel), { recursive: true });
  }
  const sentinelPath = join(mockHome, '.claude', 'sentinel-keep.txt');
  writeFileSync(sentinelPath, 'must-not-be-deleted', 'utf8');
  mkdirSync(customDir, { recursive: true });
  const customSentinel = join(customDir, 'sibling-keep.txt');
  writeFileSync(customSentinel, 'keep-me', 'utf8');

  const app = await startEphemeralServer({ dbPath, runtimeMode: 'local-app' });
  const cloudApp = await startEphemeralServer({ dbPath: join(workDir, 'cloud.db'), runtimeMode: 'cloud-server' });
  const baseUrl = app.baseUrl;
  const cloudUrl = cloudApp.baseUrl;

  t.after(async () => {
    await app.close();
    await cloudApp.close();
    cleanupDbFiles(dbPath);
    cleanupDbFiles(join(workDir, 'cloud.db'));
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 1. 模块直调：精准识别已存在 vs 未存在 Harness
  const detectedBefore = detectHarnesses({ homeDir: mockHome });
  assert.equal(detectedBefore.supported, true);
  const byId = new Map(detectedBefore.harnesses.map((h) => [h.id, h]));
  for (const id of ['claude-code', 'codex', 'antigravity-agents', 'cursor']) {
    assert.equal(byId.get(id).detected, true, `${id} 应被识别为已存在`);
    assert.equal(byId.get(id).installed, false, `${id} 安装前应为未安装`);
  }
  for (const id of ['openclaw', 'windsurf', 'cline', 'antigravity-gemini']) {
    assert.equal(byId.get(id).detected, false, `${id} 不存在目录应为未检测到`);
  }

  // 2. 一键安装到全部 detected（4 个）并执行脱离仓库 --selfcheck
  const installRes = installSkillToHarnesses({
    targets: ['detected'],
    homeDir: mockHome,
    runSelfcheck: true
  });
  assert.equal(installRes.ok, true);
  assert.equal(installRes.installedCount, 4);
  assert.equal(installRes.failedCount, 0);
  for (const item of installRes.results) {
    assert.equal(item.ok, true, `${item.id} 安装应成功`);
    assert.equal(item.selfcheckPassed, true, `${item.id} 独立副本 --selfcheck 应通过`);
    assert.match(item.selfcheckOutput || '', /15\/15|PASS/i, `${item.id} 自检输出应含 15/15 PASS`);
    assert.ok(existsSync(join(item.targetPath, 'SKILL.md')));
    assert.ok(existsSync(join(item.targetPath, 'scripts', 'divine.mjs')));
  }

  const detectedAfter = detectHarnesses({ homeDir: mockHome });
  for (const id of ['claude-code', 'codex', 'antigravity-agents', 'cursor']) {
    const entry = detectedAfter.harnesses.find((h) => h.id === id);
    assert.equal(entry.installed, true, `${id} 安装后应显示已安装`);
    assert.equal(entry.hasScript, true);
  }

  // 3. 安全卸载：删除目标技能目录且绝不误删父目录或哨兵文件
  const uninstallRes = uninstallSkillFromHarness({ targetId: 'claude-code', homeDir: mockHome });
  assert.equal(uninstallRes.ok, true);
  assert.equal(uninstallRes.removed, true);
  assert.equal(existsSync(join(mockHome, '.claude', 'skills', 'yijing-divination')), false);
  assert.equal(existsSync(join(mockHome, '.claude', 'skills')), true, 'skills 父目录不可被误删');
  assert.equal(readFileSync(sentinelPath, 'utf8'), 'must-not-be-deleted', '父目录哨兵文件必须完好');

  // 4. HTTP API 端到端测试（仅用隔离 customDir，绝不触碰用户真实家目录）
  const apiDetect = await requestJson(baseUrl, '/api/skill/harnesses');
  assert.equal(apiDetect.status, 200);
  assert.equal(apiDetect.data.supported, true);
  assert.ok(Array.isArray(apiDetect.data.harnesses) && apiDetect.data.harnesses.length >= 8);

  const cloudDetect = await requestJson(cloudUrl, '/api/skill/harnesses');
  assert.equal(cloudDetect.status, 200);
  assert.equal(cloudDetect.data.supported, false, 'cloud-server 模式应禁用本机 Harness 安装');

  const apiInstall = await requestJson(baseUrl, '/api/skill/install', {
    method: 'POST',
    body: { customDir, runSelfcheck: true }
  });
  assert.equal(apiInstall.status, 200);
  assert.equal(apiInstall.data.ok, true);
  assert.equal(apiInstall.data.installedCount, 1);
  assert.equal(apiInstall.data.results[0].selfcheckPassed, true);
  assert.ok(existsSync(join(customDir, 'yijing-divination', 'SKILL.md')));

  const apiUninstall = await requestJson(baseUrl, '/api/skill/uninstall', {
    method: 'DELETE',
    body: { customDir }
  });
  assert.equal(apiUninstall.status, 200);
  assert.equal(apiUninstall.data.ok, true);
  assert.equal(apiUninstall.data.removed, true);
  assert.equal(existsSync(join(customDir, 'yijing-divination')), false);
  assert.equal(readFileSync(customSentinel, 'utf8'), 'keep-me', 'HTTP 卸载绝不可误删自定义父目录及同级文件');
});
