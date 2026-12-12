import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../src/db/database.mjs';
import { createAppServer } from '../src/server.mjs';
import { decryptSecret, encryptSecret, isEncryptedSecret } from '../src/server/crypto-vault.mjs';
process.env.YIJING_ADMIN_PASSWORD = 'admin123456';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const WORKSPACE_TEMP_PARENT = resolve(PROJECT_ROOT, '..', 'temp');
const CLI_PATH = join(PROJECT_ROOT, 'src', 'cli.mjs');

/**
 * 创建测试专属隔离临时目录（优先落在工作区 temp/enterprise-verifier，CI 环境回退系统临时目录）。
 *
 * @param {string} prefix 目录前缀
 * @returns {string} 新建隔离临时目录绝对路径
 */
function createIsolatedTempDir(prefix) {
  const baseDir = existsSync(WORKSPACE_TEMP_PARENT)
    ? join(WORKSPACE_TEMP_PARENT, 'enterprise-verifier')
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
 * 发送 HTTP 请求并解析响应状态、JSON/文本载荷与响应头。
 *
 * @param {string} baseUrl 服务基础 URL
 * @param {string} path 路由路径
 * @param {object} [options] 请求选项
 * @param {string} [options.method='GET'] HTTP 方法
 * @param {string} [options.token] 可选 Bearer Token
 * @param {any} [options.body] 可选 JSON 对象
 * @param {string} [options.rawBody] 可选原始字符串请求体（用于测畸形 JSON 或超大载荷）
 * @param {Record<string, string>} [options.headers] 附加请求头
 * @returns {Promise<{ status: number, data: any, text: string, headers: Headers }>} 响应结果
 */
async function sendRequest(baseUrl, path, { method = 'GET', token, body, rawBody, headers: extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const payload = rawBody !== undefined ? rawBody : (body !== undefined ? JSON.stringify(body) : undefined);
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let data = text;
  if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, data, text, headers: res.headers };
}

/**
 * 启动绑定随机空闲回环端口的应用服务器实例并返回便捷控制句柄。
 *
 * @param {object} options createAppServer 参数
 * @returns {Promise<{ server: import('node:http').Server, baseUrl: string, port: number, close: () => Promise<void> }>} 运行句柄
 */
async function startTestServer(options) {
  const server = createAppServer(options);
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

test('门禁1A：AES-256-GCM 静态密钥加密（YIJING_MASTER_KEY）、篡改校验与历史明文向后兼容', (t) => {
  const workDir = createIsolatedTempDir('vault');
  const dbPath = join(workDir, 'vault.db');
  const prevMasterKey = process.env.YIJING_MASTER_KEY;
  t.after(() => {
    if (prevMasterKey === undefined) delete process.env.YIJING_MASTER_KEY;
    else process.env.YIJING_MASTER_KEY = prevMasterKey;
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });

  const masterKey = 'enterprise-vault-master-key-2026-x9k2p7m4q1';
  const secretPlain = 'sk-enterprise-live-9876543210abcdef';

  // 1. 加密原语：独立随机 IV、防二次加密、认证标签防篡改、错误主密钥拒绝解密
  const cipherA = encryptSecret(secretPlain, masterKey);
  const cipherB = encryptSecret(secretPlain, masterKey);
  assert.equal(isEncryptedSecret(cipherA), true);
  assert.ok(cipherA.startsWith('enc:v1:'), '密文必须以 enc:v1: 开头');
  assert.notEqual(cipherA, cipherB, '相同明文两次加密必须生成不同随机 IV 与密文');
  assert.ok(!cipherA.includes(secretPlain), '密文中不得出现明文片段');
  assert.equal(encryptSecret(cipherA, masterKey), cipherA, '已加密密文不得二次加密');
  assert.equal(decryptSecret(cipherA, masterKey), secretPlain);

  const parts = cipherA.split(':');
  const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}:${parts[4].slice(0, -2)}${parts[4].endsWith('00') ? 'ff' : '00'}`;
  assert.throws(() => decryptSecret(tampered, masterKey), '密文被篡改时 GCM 认证标签必须校验失败');
  assert.throws(() => decryptSecret(cipherA, 'wrong-master-key-0000'), '错误主密钥必须解密失败');

  // 2. 显式关闭密钥环时写入历史明文记录（向后兼容模式）
  delete process.env.YIJING_MASTER_KEY;
  const legacyPlain = 'sk-legacy-plaintext-key-11223344';
  const dbLegacy = createDatabase(dbPath, { keyring: false });
  const legacySaved = dbLegacy.upsertAiConfig({
    name: '历史明文配置',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: legacyPlain,
    isActive: true
  });
  dbLegacy.close();

  const rawInspect1 = new DatabaseSync(dbPath);
  const rawLegacyRow = rawInspect1.prepare('SELECT api_key FROM ai_configs WHERE id = ?').get(legacySaved.id);
  rawInspect1.close();
  assert.equal(rawLegacyRow.api_key, legacyPlain, '显式关闭密钥环时保持明文落盘以兼容本机轻量场景');

  // 3. 启用 YIJING_MASTER_KEY 后写入新配置，直查 SQLite 绝无明文，同时无缝兼容旧明文记录
  process.env.YIJING_MASTER_KEY = masterKey;
  const dbVault = createDatabase(dbPath);
  const encSaved = dbVault.upsertAiConfig({
    name: '企业加密配置',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: secretPlain,
    isActive: true
  });

  // 公开列表仅脱敏掩码，不包含明文也不暴露密文原文
  const maskedList = dbVault.listAiConfigs();
  const maskedEncItem = maskedList.find((item) => item.id === encSaved.id);
  assert.ok(maskedEncItem.apiKey.includes('****'), '列表接口必须掩码脱敏');
  assert.ok(!maskedEncItem.apiKey.includes(secretPlain), '列表接口严禁输出明文 API Key');
  assert.ok(!maskedEncItem.apiKey.startsWith('enc:v1:'), '列表接口不应泄漏原始密文');

  // 服务端内部读取 includeSecret 自动解密还原完整明文，且旧明文记录仍可透明读取
  const activeDecrypted = dbVault.getActiveAiConfig({ includeSecret: true });
  assert.equal(activeDecrypted.apiKey, secretPlain, '启用主密钥后读取必须准确解密还原明文');
  const legacyDecrypted = dbVault.getAiConfigById(legacySaved.id, { includeSecret: true });
  assert.equal(legacyDecrypted.apiKey, legacyPlain, '启用主密钥后历史未加密明文记录必须无缝向后兼容');
  dbVault.close();

  // 直查 SQLite 原表确认无明文落盘
  const rawInspect2 = new DatabaseSync(dbPath);
  const rawEncRow = rawInspect2.prepare('SELECT api_key FROM ai_configs WHERE id = ?').get(encSaved.id);
  rawInspect2.close();
  assert.ok(rawEncRow.api_key.startsWith('enc:v1:'), 'SQLite 原始表 api_key 必须以 enc:v1: 开头');
  assert.ok(!rawEncRow.api_key.includes(secretPlain), 'SQLite 原始表绝不可包含明文密钥');
});

test('门禁1B：限流 429+Retry-After、413 体积防护、400 畸形 JSON、CORS 白名单与全套安全响应头', async (t) => {
  const workDir = createIsolatedTempDir('security-gw');
  const dbPath = join(workDir, 'security-gw.db');
  const app = await startTestServer({
    dbPath,
    runtimeMode: 'web-server',
    maxBodyBytes: 4096,
    corsOrigins: 'https://yijing-portal.example.com',
    rateLimit: { windowMs: 60000, authMax: 3, apiMax: 60 }
  });
  t.after(async () => {
    await app.close();
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });

  // 1. 校验全套安全响应头与 X-Request-Id（透传合法 ID、重置非法注入 ID）
  const validReqId = 'req-enterprise-audit-2026';
  const healthRes = await sendRequest(app.baseUrl, '/api/health', {
    headers: { 'X-Request-Id': validReqId }
  });
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.ok(String(healthRes.headers.get('permissions-policy') || '').includes('camera=()'));
  assert.equal(healthRes.headers.get('x-request-id'), validReqId);

  const badIdRes = await sendRequest(app.baseUrl, '/api/ready', {
    headers: { 'X-Request-Id': 'bad<script>id' }
  });
  assert.equal(badIdRes.status, 200);
  assert.notEqual(badIdRes.headers.get('x-request-id'), 'bad<script>id');
  assert.ok(badIdRes.headers.get('x-request-id').length >= 16);

  // 2. CORS 白名单验证
  const allowedOriginRes = await sendRequest(app.baseUrl, '/api/health', {
    headers: { Origin: 'https://yijing-portal.example.com' }
  });
  assert.equal(allowedOriginRes.headers.get('access-control-allow-origin'), 'https://yijing-portal.example.com');

  const androidOriginRes = await sendRequest(app.baseUrl, '/api/health', {
    headers: { Origin: 'https://appassets.androidplatform.net' }
  });
  assert.equal(androidOriginRes.headers.get('access-control-allow-origin'), 'https://appassets.androidplatform.net');

  const evilOriginRes = await sendRequest(app.baseUrl, '/api/health', {
    headers: { Origin: 'https://evil-attacker.example.net' }
  });
  assert.equal(evilOriginRes.headers.get('access-control-allow-origin'), null, '未授权跨域来源严禁返回 Allow-Origin');

  // 3. 畸形 JSON 返回 400
  const malformedRes = await sendRequest(app.baseUrl, '/api/divine', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    rawBody: '{"mode": "liuyao", broken_json'
  });
  assert.equal(malformedRes.status, 400, '畸形 JSON 必须返回 400');

  // 4. 超大请求体触发 413 Payload Too Large
  const oversizedRes = await sendRequest(app.baseUrl, '/api/divine', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    rawBody: JSON.stringify({ mode: 'liuyao', question: '测'.repeat(3000) })
  });
  assert.equal(oversizedRes.status, 413, '超过 maxBodyBytes 的请求体必须返回 413');

  // 5. 紧阈值登录限流触发 429 + Retry-After，且健康/就绪探针豁免限流
  for (let i = 0; i < 3; i++) {
    const attempt = await sendRequest(app.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { account: 'admin', password: `wrong-pass-${i}` }
    });
    assert.equal(attempt.status, 401, `第 ${i + 1} 次失败登录应为 401`);
  }
  const throttled = await sendRequest(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'wrong-pass-4' }
  });
  assert.equal(throttled.status, 429, '超过 authMax 阈值必须返回 429');
  const retryAfter = Number(throttled.headers.get('retry-after'));
  assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1, '429 响应必须携带正整数 Retry-After 头');
  assert.equal(throttled.headers.get('x-ratelimit-remaining'), '0');

  const healthAfterThrottle = await sendRequest(app.baseUrl, '/api/health');
  const readyAfterThrottle = await sendRequest(app.baseUrl, '/api/ready');
  assert.equal(healthAfterThrottle.status, 200, '/api/health 必须豁免限流');
  assert.equal(readyAfterThrottle.status, 200, '/api/ready 必须豁免限流');
});

test('门禁1C：生产探针、审计日志全链路记录与筛选、权限隔离及 CLI 运维命令', async (t) => {
  const workDir = createIsolatedTempDir('probes-audit');
  const dbPath = join(workDir, 'probes-audit.db');
  const prevMasterKey = process.env.YIJING_MASTER_KEY;
  process.env.YIJING_MASTER_KEY = 'audit-test-master-key-2026';
  const app = await startTestServer({
    dbPath,
    runtimeMode: 'web-server',
    rateLimit: { disabled: true }
  });
  t.after(async () => {
    await app.close();
    if (prevMasterKey === undefined) delete process.env.YIJING_MASTER_KEY;
    else process.env.YIJING_MASTER_KEY = prevMasterKey;
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });

  // 1. /api/health、/api/ready 与 /api/meta 能力协商
  const health = await sendRequest(app.baseUrl, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.status, 'healthy');
  assert.equal(health.data.protocolVersion, 2);
  assert.equal(health.data.db.ok, true);
  assert.equal(health.data.db.encryptedVault, true);

  const ready = await sendRequest(app.baseUrl, '/api/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.data.ok, true);
  assert.equal(ready.data.ready, true);
  assert.equal(ready.data.checks.database, true);
  assert.equal(ready.data.checks.corpus, true);

  const meta = await sendRequest(app.baseUrl, '/api/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.data.protocolVersion, 2);
  assert.equal(meta.data.capabilities.vaultEncrypted, true);
  assert.equal(meta.data.capabilities.admin, true);

  // 2. 未登录访问管理审计与全站备份必须 401
  assert.equal((await sendRequest(app.baseUrl, '/api/admin/audit-logs')).status, 401);
  assert.equal((await sendRequest(app.baseUrl, '/api/admin/backup')).status, 401);

  // 3. 触发登录失败 + 管理员成功登录 + 新建普通用户 + 修改用户 + 定向优化与下发
  const badLogin = await sendRequest(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'bad-password-never-log-me' }
  });
  assert.equal(badLogin.status, 401);

  const adminLogin = await sendRequest(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456', deviceLabel: 'Admin-Console' }
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  const createdUser = await sendRequest(app.baseUrl, '/api/admin/users', {
    method: 'POST',
    token: adminToken,
    body: { username: 'audit_member', displayName: '沈砚青', password: 'memberPassword123', role: 'user' }
  });
  assert.equal(createdUser.status, 200);
  const memberId = createdUser.data.user.id;

  const memberLogin = await sendRequest(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'audit_member', password: 'memberPassword123', deviceLabel: 'Member-Web' }
  });
  assert.equal(memberLogin.status, 200);
  const memberToken = memberLogin.data.token;

  // 普通用户访问管理审计日志与全站备份必须 403
  assert.equal((await sendRequest(app.baseUrl, '/api/admin/audit-logs', { token: memberToken })).status, 403);
  assert.equal((await sendRequest(app.baseUrl, '/api/admin/backup', { token: memberToken })).status, 403);

  // 管理员修改用户显示名
  const updateRes = await sendRequest(app.baseUrl, `/api/admin/users/${memberId}`, {
    method: 'PUT',
    token: adminToken,
    body: { displayName: '沈砚青（已核验）' }
  });
  assert.equal(updateRes.status, 200);

  // 构造 2 条带反馈标签的已验卦，执行定向策略优化与下发
  const chartIds = [];
  for (let i = 0; i < 2; i++) {
    const divRes = await sendRequest(app.baseUrl, '/api/divine', {
      method: 'POST',
      token: memberToken,
      body: {
        mode: 'liuyao',
        method: 'manual',
        lines: [7, 8, 9, 7, 8, 6],
        question: `审计闭环验卦示例 ${i + 1}`,
        datetime: `2026-09-0${i + 1}T10:30:00+08:00`
      }
    });
    assert.equal(divRes.status, 200);
    const chartId = divRes.data.chartId;
    chartIds.push(chartId);
    const verRes = await sendRequest(app.baseUrl, `/api/readings/${chartId}/verify`, {
      method: 'PUT',
      token: memberToken,
      body: {
        outcome: 'partial',
        actualOutcome: '方向正确但应期推迟三日',
        feedbackTags: ['应期偏晚', '忽视空破'],
        verifiedAt: `2026-09-1${i + 1}T18:00:00+08:00`
      }
    });
    assert.equal(verRes.status, 200);
  }

  const optRes = await sendRequest(app.baseUrl, '/api/admin/strategy/optimize', {
    method: 'POST',
    token: adminToken,
    body: {
      targetScope: 'selected_users',
      targetUserIds: [memberId],
      selectedChartIds: chartIds,
      apply: false,
      note: '企业级审计测试定向优化'
    }
  });
  assert.equal(optRes.status, 200);
  const runId = optRes.data.run.id;

  const applyRes = await sendRequest(app.baseUrl, `/api/admin/strategy/optimizations/${runId}/apply`, {
    method: 'POST',
    token: adminToken,
    body: {}
  });
  assert.equal(applyRes.status, 200);

  // 4. 校验 audit_logs 完整覆盖上述动作且支持多维筛选，绝不记录明文密码
  const allAudit = await sendRequest(app.baseUrl, '/api/admin/audit-logs?limit=100', { token: adminToken });
  assert.equal(allAudit.status, 200);
  const actions = new Set(allAudit.data.items.map((item) => item.action));
  for (const expected of [
    'auth.login_failed',
    'auth.login',
    'admin.user_create',
    'admin.user_update',
    'admin.strategy_optimize',
    'admin.strategy_apply'
  ]) {
    assert.ok(actions.has(expected), `审计日志必须自动记录 ${expected}`);
  }
  const serializedLogs = JSON.stringify(allAudit.data);
  assert.ok(!serializedLogs.includes('bad-password-never-log-me'), '审计日志严禁包含失败登录明文密码');
  assert.ok(!serializedLogs.includes('admin123456'), '审计日志严禁包含明文密码');

  const failedOnly = await sendRequest(app.baseUrl, '/api/admin/audit-logs?action=auth.login_failed&status=failed', {
    token: adminToken
  });
  assert.equal(failedOnly.status, 200);
  assert.ok(failedOnly.data.items.length >= 1);
  assert.ok(failedOnly.data.items.every((item) => item.action === 'auth.login_failed' && item.status === 'failed'));

  // 5. CLI --audit-logs 与 --backup 命令核验
  const cliAuditOut = execFileSync(process.execPath, [CLI_PATH, '--db', dbPath, '--audit-logs', '10', '--format', 'json'], {
    encoding: 'utf8'
  });
  const cliAuditJson = JSON.parse(cliAuditOut);
  assert.ok(Array.isArray(cliAuditJson.items) && cliAuditJson.items.length >= 1);

  const cliBackupFile = join(workDir, 'cli-backup.json');
  execFileSync(process.execPath, [CLI_PATH, '--db', dbPath, '--backup', cliBackupFile], { encoding: 'utf8' });
  const cliBackup = JSON.parse(readFileSync(cliBackupFile, 'utf8'));
  assert.equal(cliBackup.type, 'admin-full-backup');
  assert.ok(!JSON.stringify(cliBackup).includes('scrypt$'), 'CLI 备份严禁泄露密码哈希');
});

test('门禁1D：多设备会话精准吊销、防跨用户越权吊销、个人导出与管理员全站脱敏备份', async (t) => {
  const workDir = createIsolatedTempDir('sessions-export');
  const dbPath = join(workDir, 'sessions-export.db');
  const prevMasterKey = process.env.YIJING_MASTER_KEY;
  process.env.YIJING_MASTER_KEY = 'export-vault-key-2026-z8r3t6';
  const app = await startTestServer({
    dbPath,
    runtimeMode: 'web-server',
    rateLimit: { disabled: true }
  });
  t.after(async () => {
    await app.close();
    if (prevMasterKey === undefined) delete process.env.YIJING_MASTER_KEY;
    else process.env.YIJING_MASTER_KEY = prevMasterKey;
    cleanupDbFiles(dbPath);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });

  // 1. 注册账号 A（设备 1）并二次登录（设备 2），另注册账号 B 用于防越权测试
  const regA = await sendRequest(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: {
      username: 'lin_qingdai',
      displayName: '林青黛',
      password: 'UserAlphaPass#2026',
      deviceLabel: 'Workstation-Desktop'
    }
  });
  assert.equal(regA.status, 200);
  const tokenDev1 = regA.data.token;

  const loginDev2 = await sendRequest(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: {
      account: 'lin_qingdai',
      password: 'UserAlphaPass#2026',
      deviceLabel: 'Mobile-Companion'
    }
  });
  assert.equal(loginDev2.status, 200);
  const tokenDev2 = loginDev2.data.token;

  const regB = await sendRequest(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: {
      username: 'other_user_b',
      displayName: '顾松烟',
      password: 'UserBetaPass#2026',
      deviceLabel: 'Other-Device'
    }
  });
  assert.equal(regB.status, 200);
  const tokenUserB = regB.data.token;

  // 2. 列出账号 A 的 2 条在线会话并校验 isCurrent 标识及零令牌泄漏
  const sessionsRes = await sendRequest(app.baseUrl, '/api/auth/sessions', { token: tokenDev1 });
  assert.equal(sessionsRes.status, 200);
  assert.equal(sessionsRes.data.items.length, 2, '同一账号两处登录必须列出 2 条会话');
  const currentSess = sessionsRes.data.items.find((s) => s.isCurrent === true);
  const otherSess = sessionsRes.data.items.find((s) => s.isCurrent === false);
  assert.ok(currentSess && otherSess, '必须精确区分当前会话与另一设备会话');
  assert.equal(currentSess.deviceLabel, 'Workstation-Desktop');
  assert.equal(otherSess.deviceLabel, 'Mobile-Companion');
  const sessJson = JSON.stringify(sessionsRes.data);
  assert.ok(!sessJson.includes('token_hash') && !sessJson.includes('tokenHash'), '会话列表严禁暴露 tokenHash');
  assert.ok(!sessJson.includes(tokenDev1) && !sessJson.includes(tokenDev2), '会话列表严禁暴露原始令牌');

  // 3. 账号 B 企图跨租户吊销账号 A 的会话必须无效
  const crossRevoke = await sendRequest(app.baseUrl, `/api/auth/sessions/${otherSess.id}`, {
    method: 'DELETE',
    token: tokenUserB
  });
  assert.equal(crossRevoke.status, 200);
  assert.equal(crossRevoke.data.revoked, false, '其他用户不得跨租户吊销他人会话');
  assert.equal((await sendRequest(app.baseUrl, '/api/auth/sessions', { token: tokenDev2 })).status, 200);

  // 4. 账号 A 精准吊销设备 2：设备 2 立即 401，设备 1 继续 200
  const revokeRes = await sendRequest(app.baseUrl, `/api/auth/sessions/${otherSess.id}`, {
    method: 'DELETE',
    token: tokenDev1
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.data.revoked, true);

  const dev2After = await sendRequest(app.baseUrl, '/api/auth/sessions', { token: tokenDev2 });
  assert.equal(dev2After.status, 401, '被吊销设备的会话令牌必须立即返回 401');

  const dev1After = await sendRequest(app.baseUrl, '/api/auth/sessions', { token: tokenDev1 });
  assert.equal(dev1After.status, 200, '当前设备会话必须继续有效返回 200');
  assert.equal(dev1After.data.items.length, 1);

  // 5. 为账号 A 写入卦录与含敏感明文 Key 的 AI 配置，校验 /api/account/export 与 /api/admin/backup 脱敏完整性
  const sensitiveApiKey = 'sk-top-secret-never-export-9988776655';
  const cfgRes = await sendRequest(app.baseUrl, '/api/ai/configs', {
    method: 'POST',
    token: tokenDev1,
    body: {
      name: '私有 DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: sensitiveApiKey,
      isActive: true
    }
  });
  assert.equal(cfgRes.status, 200);

  const readingRes = await sendRequest(app.baseUrl, '/api/divine', {
    method: 'POST',
    token: tokenDev1,
    body: {
      mode: 'meihua',
      method: 'numbers',
      numbers: [12, 27],
      question: '个人导出完整性校验'
    }
  });
  assert.equal(readingRes.status, 200);

  const exportRes = await sendRequest(app.baseUrl, '/api/account/export', { token: tokenDev1 });
  assert.equal(exportRes.status, 200);
  assert.ok(String(exportRes.headers.get('content-disposition') || '').includes('attachment;'));
  assert.equal(exportRes.data.readings.length, 1);
  assert.equal(exportRes.data.aiConfigs.length, 1);
  assert.ok(exportRes.data.aiConfigs[0].apiKey.includes('****'), '账号导出中的 AI Key 必须脱敏');
  assert.ok(!exportRes.text.includes(sensitiveApiKey), '账号导出严禁包含明文 API Key');
  assert.ok(!exportRes.text.includes('scrypt$'), '账号导出严禁包含密码哈希');
  assert.ok(!exportRes.text.includes(tokenDev1), '账号导出严禁包含会话令牌');
  assert.ok(!exportRes.text.includes('enc:v1:'), '账号导出不应暴露底层密文块');

  const adminLogin = await sendRequest(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'admin123456' }
  });
  const adminToken = adminLogin.data.token;

  const backupRes = await sendRequest(app.baseUrl, '/api/admin/backup', { token: adminToken });
  assert.equal(backupRes.status, 200);
  assert.ok(String(backupRes.headers.get('content-disposition') || '').includes('attachment;'));
  assert.equal(backupRes.data.type, 'admin-full-backup');
  assert.ok(backupRes.data.users.length >= 3);
  assert.ok(backupRes.data.readings.length >= 1);
  assert.ok(backupRes.data.recentAuditLogs.length >= 1);
  assert.ok(!backupRes.text.includes(sensitiveApiKey), '管理员全站备份严禁包含明文 API Key');
  assert.ok(!backupRes.text.includes('scrypt$'), '管理员全站备份严禁包含密码哈希');
  assert.ok(!backupRes.text.includes(tokenDev1) && !backupRes.text.includes(adminToken), '管理员备份严禁包含会话令牌');
  assert.ok(!backupRes.text.includes('token_hash') && !backupRes.text.includes('passwordHash'), '管理员备份严禁包含敏感哈希字段');
  assert.equal(backupRes.data.aiConfigs.every((cfg) => cfg.isGlobal === true), true, '管理员备份不得包含用户私有 AI 配置');
});

test('门禁1E：企业级部署配置文件与开源合规文档完备性校验', () => {
  const requiredFiles = [
    { rel: 'Dockerfile', mustInclude: ['FROM node:24.19.0-alpine', 'USER yijing', 'HEALTHCHECK', '/api/health', 'node src/cli.mjs --selfcheck', '/data/yijing.db'] },
    { rel: 'docker-compose.yml', mustInclude: ['yijing-divination', '${HOST:-127.0.0.1}', '${PORT:-3864}', 'YIJING_MASTER_KEY', 'read_only: true', 'cap_drop:', 'no-new-privileges:true'] },
    { rel: '.dockerignore', mustInclude: ['node_modules', '.git', 'temp'] },
    { rel: '.env.example', mustInclude: ['HOST=', 'PORT=', 'YIJING_MASTER_KEY', 'YIJING_ADMIN_PASSWORD', 'YIJING_TRUST_PROXY'] },
    { rel: 'deploy/nginx.conf.example', mustInclude: ['proxy_buffering', 'off;', '/api/ai/interpret', 'Strict-Transport-Security', 'client_max_body_size 2m'] },
    { rel: 'LICENSE', mustInclude: ['MIT License', 'Permission is hereby granted, free of charge'] },
    { rel: 'SECURITY.md', mustInclude: ['AES-256-GCM', 'YIJING_MASTER_KEY', 'scrypt', 'audit_logs', '429'] },
    { rel: 'CHANGELOG.md', mustInclude: ['[0.0.4]', 'crypto-vault.mjs', 'rate-limiter.mjs', 'audit_logs'] },
    { rel: 'CONTRIBUTING.md', mustInclude: ['npm test', 'npm run selfcheck', 'JSDoc', 'backdrop-filter', 'window.confirm'] }
  ];

  const badPlaceholders = [/\bTODO\b/i, /\bFIXME\b/i, /\bTBD\b/i, /\bPLACEHOLDER\b/i, /\[insert\s+/i];

  for (const spec of requiredFiles) {
    const absPath = join(PROJECT_ROOT, spec.rel);
    assert.equal(existsSync(absPath), true, `缺少企业级必备交付文件：${spec.rel}`);
    const content = readFileSync(absPath, 'utf8');
    assert.ok(content.trim().length >= 80, `${spec.rel} 内容过短`);
    for (const token of spec.mustInclude) {
      assert.ok(content.includes(token), `${spec.rel} 缺少关键内容：${token}`);
    }
    for (const badRe of badPlaceholders) {
      assert.equal(badRe.test(content), false, `${spec.rel} 存在未清理占位符：${badRe}`);
    }
  }

  const compose = readFileSync(join(PROJECT_ROOT, 'docker-compose.yml'), 'utf8');
  assert.doesNotMatch(compose, /env_file:/, 'Compose 不应整包注入 .env');
  assert.match(compose, /- "\$\{HOST:-127\.0\.0\.1\}:\$\{PORT:-3864\}:3864"/);
  assert.match(compose, /YIJING_MASTER_KEY:\s*"\$\{YIJING_MASTER_KEY:-\}"/);
  assert.match(compose, /YIJING_ADMIN_PASSWORD:\s*"\$\{YIJING_ADMIN_PASSWORD:\?/);
  assert.doesNotMatch(compose, /NODE_ENV:|YIJING_DB_PATH:|HOST:\s+"|PORT:\s+"/, 'Compose 不应重复 Dockerfile 已定义的运行时变量');
  assert.doesNotMatch(compose, /YIJING_SERVER_MODE:|YIJING_CORS_ORIGINS:/, 'Docker 镜像固定为 cloud-server，且同源部署无需 CORS 白名单');

  const envExample = readFileSync(join(PROJECT_ROOT, '.env.example'), 'utf8');
  assert.match(envExample, /^HOST=127\.0\.0\.1$/m);
  assert.match(envExample, /^PORT=3864$/m);
  assert.match(envExample, /# YIJING_MASTER_KEY=/);
  assert.match(envExample, /^YIJING_ADMIN_PASSWORD=$/m);
  assert.doesNotMatch(envExample, /^YIJING_DB_PATH=|^YIJING_RATE_LIMIT_|^YIJING_AI_|^YIJING_SERVER_MODE=|^YIJING_CORS_ORIGINS=/m, '.env 不应保留有默认值的冗余变量');
});
