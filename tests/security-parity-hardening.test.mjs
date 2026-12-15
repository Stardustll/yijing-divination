import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { versionCode } from '../packaging/scripts/release-policy.mjs';
import { buildDirectReadingMessages } from '../src/ai/interpreter.mjs';
import { callAiCompletion, streamAiCompletion, validateAiUpstreamUrl } from '../src/ai/provider.mjs';
import { buildCalendarInfo } from '../src/core/calendar.mjs';
import { divine } from '../src/core/divine.mjs';
import { createDatabase } from '../src/db/database.mjs';
import { SCHEMA_VERSION } from '../src/db/schema.mjs';
import { isEncryptedSecret } from '../src/server/crypto-vault.mjs';
import { createAppServer } from '../src/server.mjs';
import { resolveClientServerSettings } from '../web/client-server.mjs';
import {
  DEFAULT_STRATEGY_CONFIG,
  divineOffline,
  ensureOfflineData
} from '../web/offline-engine.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.env.YIJING_ADMIN_PASSWORD = 'AdminPassword#2026';

/**
 * 发送 JSON HTTP 请求并返回状态码、解析体与响应头。
 *
 * @param {string} baseUrl 服务基址
 * @param {string} path 请求路径
 * @param {object} [options] 请求选项
 * @returns {Promise<{ status: number, data: any, text: string, headers: Headers }>} 响应结果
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
  return { status: res.status, data, text, headers: res.headers };
}

/**
 * 启动绑定随机回环端口的应用服务器。
 *
 * @param {object} [opts] createAppServer 配置
 * @returns {Promise<{ server: import('node:http').Server, port: number, baseUrl: string, close: () => Promise<void> }>} 服务句柄
 */
async function startApp(opts = {}) {
  const server = createAppServer({ dbPath: ':memory:', runtimeMode: 'web-server', rateLimit: false, ...opts });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    }
  };
}

test('安全加固-1：多数据库实例主密钥严格隔离与 sync_state.auth_token 静态加密落库', (t) => {
  const prevMaster = process.env.YIJING_MASTER_KEY;
  delete process.env.YIJING_MASTER_KEY;
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-vault-iso-'));
  let dbA = null;
  let dbB = null;
  t.after(() => {
    try {
      dbA?.close();
    } finally {
      dbB?.close();
      if (prevMaster !== undefined) process.env.YIJING_MASTER_KEY = prevMaster;
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  const dbAPath = join(workDir, 'a.db');
  const dbBPath = join(workDir, 'b.db');
  dbA = createDatabase(dbAPath, { keyring: true });
  dbB = createDatabase(dbBPath, { keyring: true });

  dbA.upsertAiConfig({ name: 'cfg-a', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'test-key-alpha-111', model: 'deepseek-chat' });
  dbB.upsertAiConfig({ name: 'cfg-b', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'test-key-beta-222', model: 'deepseek-chat' });
  dbA.setSyncState({ remoteUrl: 'https://sync-a.example.com', user: { id: 'u1', username: 'u1' }, authToken: 'sync-secret-alpha', claimLocalData: true });
  dbB.setSyncState({ remoteUrl: 'https://sync-b.example.com', user: { id: 'u2', username: 'u2' }, authToken: 'sync-secret-beta', claimLocalData: true });

  // 即使后打开 dbB 覆盖过全局 runtimeMasterKey，先打开的 dbA 仍能凭借各自闭环主密钥正确解密
  const cfgA = dbA.getActiveAiConfig({ includeSecret: true });
  const cfgB = dbB.getActiveAiConfig({ includeSecret: true });
  assert.equal(cfgA?.apiKey, 'test-key-alpha-111');
  assert.equal(cfgB?.apiKey, 'test-key-beta-222');
  assert.equal(dbA.getSyncState({ includeToken: true }).authToken, 'sync-secret-alpha');
  assert.equal(dbB.getSyncState({ includeToken: true }).authToken, 'sync-secret-beta');

  // 验证底层 sync_state.auth_token 落盘为密文
  const rawA = new DatabaseSync(dbAPath, { readOnly: true });
  try {
    const row = rawA.prepare('SELECT auth_token FROM sync_state WHERE id = 1').get();
    assert.equal(isEncryptedSecret(row.auth_token), true, 'sync_state.auth_token 应为 enc:v1: 密文');
  } finally {
    rawA.close();
  }
});

test('安全加固-2：联合主键 (owner_id, chart_id) 租户隔离、v2->v3 迁移、claimLocalData 级联与 SAVEPOINT 嵌套回滚', (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-composite-pk-'));
  let db = null;
  let claimDb = null;
  t.after(() => {
    try {
      claimDb?.close();
    } finally {
      db?.close();
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  // 1. 构造 v2 单主键旧库并验证升级到 v3
  const v2Path = join(workDir, 'v2.db');
  const legacySql = new DatabaseSync(v2Path);
  legacySql.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE readings (
      chart_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT 'local',
      created_at TEXT NOT NULL,
      updated_at TEXT,
      deleted_at TEXT,
      mode TEXT NOT NULL,
      method TEXT NOT NULL,
      question TEXT NOT NULL DEFAULT '',
      category_id TEXT NOT NULL DEFAULT 'general',
      category_name TEXT NOT NULL DEFAULT '综合占问',
      ben_name TEXT NOT NULL DEFAULT '',
      bian_name TEXT NOT NULL DEFAULT '',
      chart_json TEXT NOT NULL,
      rule_summary TEXT NOT NULL DEFAULT '',
      strategy_version_id INTEGER
    );
    CREATE TABLE ai_interpretations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL DEFAULT 'local',
      client_uid TEXT,
      chart_id TEXT NOT NULL REFERENCES readings(chart_id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      provider_name TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      strategy_version_id INTEGER,
      prompt_snapshot TEXT,
      usage_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE verifications (
      chart_id TEXT PRIMARY KEY REFERENCES readings(chart_id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL DEFAULT 'local',
      outcome TEXT NOT NULL DEFAULT 'pending',
      accuracy_score INTEGER,
      timing_match TEXT NOT NULL DEFAULT 'na',
      actual_event TEXT NOT NULL DEFAULT '',
      feedback_tags_json TEXT NOT NULL DEFAULT '[]',
      user_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    INSERT INTO readings (chart_id, owner_id, created_at, updated_at, mode, method, chart_json)
    VALUES ('YJ-LEGACY-001', 'local', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'liuyao', 'coins', '{"chartId":"YJ-LEGACY-001","hexagrams":{"ben":{"fullName":"乾为天"}}}');
    INSERT INTO verifications (chart_id, owner_id, outcome, created_at, updated_at)
    VALUES ('YJ-LEGACY-001', 'local', 'accurate', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    INSERT INTO ai_interpretations (owner_id, client_uid, chart_id, role, content, created_at)
    VALUES ('local', 'cuid-legacy-1', 'YJ-LEGACY-001', 'assistant', '旧库解卦记录', '2026-01-01T00:00:00.000Z');
    PRAGMA user_version = 2;
  `);
  legacySql.close();

  db = createDatabase(v2Path, { keyring: false });

  const rawV3 = new DatabaseSync(v2Path, { readOnly: true });
  try {
    const pkCols = rawV3.prepare('PRAGMA table_info(readings)').all().filter((c) => c.pk > 0);
    assert.equal(pkCols.length, 2, 'v2 旧库应已重建为 (owner_id, chart_id) 联合主键');
    assert.equal(Number(rawV3.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION, `升级后 user_version 应为 ${SCHEMA_VERSION}`);
  } finally {
    rawV3.close();
  }

  // 2. 验证两个用户可各自保存相同 chartId 互不冲突
  const userA = db.createUser({ username: 'tenant_a', passwordHash: 'h1', displayName: 'A' });
  const userB = db.createUser({ username: 'tenant_b', passwordHash: 'h2', displayName: 'B' });
  const chartA = divine({ mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], datetime: '2026-05-01T10:00:00+08:00', seed: 'tenant-same' });
  const chartB = { ...chartA, question: '租户B同名卦盘' };
  db.saveReading(chartA, null, userA.id);
  db.saveReading(chartB, null, userB.id);
  assert.equal(db.getReading(chartA.chartId, userB.id)?.chart?.question, '租户B同名卦盘');

  // 3. 验证纯净 v3 库中存在 verifications 与 ai_interpretations 时 claimLocalDataToUser 凭借 ON UPDATE CASCADE 顺利认领
  const claimDbPath = join(workDir, 'claim-cascade.db');
  claimDb = createDatabase(claimDbPath, { keyring: false });
  const localChart = divine({ mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], datetime: '2026-05-01T12:00:00+08:00', seed: 'claim-cascade' });
  claimDb.saveReading(localChart, null, 'local');
  claimDb.upsertVerification(localChart.chartId, { outcome: 'accurate', accuracyScore: 5 }, 'local');
  claimDb.saveInterpretation({ chartId: localChart.chartId, role: 'assistant', content: '本机解卦待认领', clientUid: 'cuid-local-1', ownerId: 'local' });
  const claimUser = claimDb.createUser({ username: 'claimer_u', passwordHash: 'h3', displayName: 'Claimer' });
  const claimRes = claimDb.claimLocalDataToUser(claimUser.id);
  assert.equal(claimRes.readings, 1);
  assert.equal(claimRes.verifications, 1);
  assert.equal(claimRes.interpretations, 1);
  assert.equal(claimDb.listInterpretations(localChart.chartId, claimUser.id).length, 1);

  // 4. 验证嵌套 SAVEPOINT 回滚隔离（内层异常被捕获后外层写入仍提交成功）
  const innerSaved = divine({ mode: 'liuyao', lines: [7, 7, 7, 7, 7, 7], datetime: '2026-05-02T10:00:00+08:00', seed: 'sp-inner' });
  const outerSaved = divine({ mode: 'liuyao', lines: [8, 8, 8, 8, 8, 8], datetime: '2026-05-02T11:00:00+08:00', seed: 'sp-outer' });
  db.runInTransaction(() => {
    db.saveReading(outerSaved, null, userA.id);
    assert.throws(() => {
      db.runInTransaction(() => {
        db.saveReading(innerSaved, null, userA.id);
        throw new Error('内层 SAVEPOINT 回滚测试');
      });
    }, /SAVEPOINT 回滚测试/);
  });
  assert.ok(db.getReading(outerSaved.chartId, userA.id), '外层事务应正常提交');
  assert.equal(db.getReading(innerSaved.chartId, userA.id), null, '内层 SAVEPOINT 失败写入应已回滚');
});

test('安全加固-3：isForceManaged 策略门控、IP 维度登录锁定、CORS 凭证隔离、畸形 Host 容错与 HTML CSP', async (t) => {
  const app = await startApp({
    runtimeMode: 'cloud-server',
    rateLimit: { accountLockMax: 2, accountLockWindowMs: 60000, apiMax: 500, authMax: 500 },
    trustProxy: true,
    corsOrigins: 'https://trusted.example.com'
  });
  t.after(() => app.close());

  const adminLogin = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: process.env.YIJING_ADMIN_PASSWORD }
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  // 创建普通用户并验证在 aiPolicy.enabled=false 且 allowUserCustomAi=false 时不会误锁
  await app.server.db.updateAuthPolicy({ registrationMode: 'open', requireEmail: false, requireRegisterNote: false });
  app.server.db.updateAiPolicy({ enabled: false, allowUserCustomAi: false, dailyLimitPerUser: 0 }, adminLogin.data.user.id);
  const regUser = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'normal_u1', password: 'Password123', displayName: '普通用户' }
  });
  assert.equal(regUser.status, 200);
  const userToken = regUser.data.token;
  assert.equal(app.server.db.forOwner(regUser.data.user.id, 'user').isForceManaged(), false, '统一托管未启用时不应误锁普通用户');

  const customSave = await reqJson(app.baseUrl, '/api/ai/configs', {
    method: 'POST',
    token: userToken,
    body: { name: '个人本地规则', provider: 'local-rule', model: 'classical-rule-engine' }
  });
  assert.equal(customSave.status, 200);

  // IP 维度登录防爆破：IP1 锁定不应封锁 IP2 的同一用户名登录
  for (let i = 0; i < 2; i++) {
    const bad = await reqJson(app.baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '10.10.1.1' },
      body: { account: 'normal_u1', password: 'WrongPassword1' }
    });
    assert.equal(bad.status, 401);
  }
  const lockedIp1 = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { 'X-Forwarded-For': '10.10.1.1' },
    body: { account: 'normal_u1', password: 'Password123' }
  });
  assert.equal(lockedIp1.status, 429);

  const okIp2 = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { 'X-Forwarded-For': '10.10.1.2' },
    body: { account: 'normal_u1', password: 'Password123' }
  });
  assert.equal(okIp2.status, 200, '不同来源 IP 不应被他人爆破误锁定');

  // CORS：跨端口任意回环 Origin 不得返回 Allow-Credentials，白名单 Origin 允许凭证
  const crossLoopbackCors = await reqJson(app.baseUrl, '/api/health', {
    headers: { Origin: `http://127.0.0.1:${app.port + 11}` }
  });
  assert.equal(crossLoopbackCors.headers.get('access-control-allow-origin'), `http://127.0.0.1:${app.port + 11}`);
  assert.equal(crossLoopbackCors.headers.get('access-control-allow-credentials'), null);

  const trustedCors = await reqJson(app.baseUrl, '/api/health', {
    headers: { Origin: 'https://trusted.example.com' }
  });
  assert.equal(trustedCors.headers.get('access-control-allow-credentials'), 'true');

  // 静态 HTML 响应附带 CSP 响应头
  const htmlRes = await fetch(`${app.baseUrl}/`);
  const csp = htmlRes.headers.get('content-security-policy') || '';
  assert.match(csp, /script-src 'self'/, 'HTML 应下发 script-src self 的 CSP');
  assert.match(csp, /object-src 'none'/, 'CSP 应禁用 object-src');

  // 畸形 Host 请求头不崩溃服务，直接返回 400
  const malformedStatus = await new Promise((resolveStatus, rejectStatus) => {
    const req = http.request({
      host: '127.0.0.1',
      port: app.port,
      path: '/api/health',
      method: 'GET',
      headers: { Host: 'bad host:invalid' }
    }, (res) => {
      res.resume();
      res.on('end', () => resolveStatus(res.statusCode));
    });
    req.on('error', rejectStatus);
    req.end();
  });
  assert.equal(malformedStatus, 400);
});

test('安全加固-4：validateAiUpstreamUrl SSRF 拦截与托管 AI 并发配额守卫', async (t) => {
  // 1. SSRF URL 校验
  await assert.rejects(() => validateAiUpstreamUrl('http://169.254.169.254/latest/meta-data', { allowPrivate: true }), /云元数据/);
  await assert.rejects(() => validateAiUpstreamUrl('https://metadata.google.internal/v1', { allowPrivate: true }), /云元数据/);
  await assert.rejects(() => validateAiUpstreamUrl('https://user:pass@api.example.com/v1', { allowPrivate: true }), /用户名或密码/);
  await assert.rejects(() => validateAiUpstreamUrl('http://api.example.com/v1', { allowPrivate: false }), /HTTPS/);
  await assert.rejects(() => validateAiUpstreamUrl('https://127.0.0.1:8080/v1', { allowPrivate: false }), /内网或本机/);
  await assert.rejects(() => validateAiUpstreamUrl('https://localhost/v1', { allowPrivate: false }), /本机或内网域名/);

  // 2. 启动带延迟的模拟上游验证并发配额竞态拦截
  let releaseUpstream;
  let notifyFirstEntered;
  const firstEntered = new Promise((r) => { notifyFirstEntered = r; });
  const slowUpstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    if (req.url === '/v1/chat/completions') {
      notifyFirstEntered();
      await new Promise((r) => { releaseUpstream = r; });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: 'mock-m', choices: [{ message: { content: '并发限额测试完成' } }], usage: { total_tokens: 10 } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => slowUpstream.listen(0, '127.0.0.1', r));
  const upstreamUrl = `http://127.0.0.1:${slowUpstream.address().port}/v1`;
  const app = await startApp({ runtimeMode: 'cloud-server' });
  t.after(async () => {
    releaseUpstream?.();
    await app.close();
    slowUpstream.closeAllConnections?.();
    await new Promise((r) => slowUpstream.close(() => r()));
  });

  const adminLogin = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: process.env.YIJING_ADMIN_PASSWORD }
  });
  await app.server.db.updateAuthPolicy({ registrationMode: 'open', requireEmail: false, requireRegisterNote: false });
  const uReg = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'quota_racer', password: 'Password123', displayName: '竞态测试用户' }
  });

  app.server.db.upsertGlobalAiConfig({
    name: 'managed-slow',
    provider: 'custom',
    baseUrl: upstreamUrl,
    apiKey: 'managed-test-secret',
    model: 'mock-m',
    isActive: true,
    enabled: true
  }, adminLogin.data.user.id);
  app.server.db.updateAiPolicy({ enabled: true, allowUserCustomAi: false, dailyLimitPerUser: 1 }, adminLogin.data.user.id);

  const chart = divine({ mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], datetime: '2026-05-03T10:00:00+08:00', seed: 'quota-race' });
  const p1 = reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: uReg.data.token,
    body: { chart }
  });
  await firstEntered;
  const p2 = await reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: uReg.data.token,
    body: { chart }
  });
  releaseUpstream();
  const r1 = await p1;
  assert.equal(r1.status, 200);
  assert.equal(p2.status, 429);
  assert.equal(p2.data.code, 'MANAGED_AI_QUOTA_EXCEEDED', '并发第二条请求必须在第一个请求尚未落库前被在途槽位拦截');
});

test('核心健壮性-5：AI 协议 URL 拼接、SSE 错误/空流拒收、日期越界与同角色合并', async (t) => {
  const captured = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    captured.push({ url: req.url, body: bodyText ? JSON.parse(bodyText) : null });
    if (req.url === '/v1/messages') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: 'anthropic ok' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      if (req.headers['x-case'] === 'sse-error') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: {"error":{"message":"upstream stream error"}}\n\n');
        return;
      }
      if (req.headers['x-case'] === 'sse-empty') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: 'gpt-x', choices: [{ message: { content: 'openai root ok' } }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections?.();
    return new Promise((r) => server.close(() => r()));
  });
  const port = server.address().port;

  // Anthropic /v1 不重复拼接 /v1/v1/messages
  const anthRes = await callAiCompletion({
    provider: 'anthropic',
    protocol: 'anthropic',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'k-test',
    model: 'claude-test'
  }, { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(anthRes.text, 'anthropic ok');
  assert.equal(captured[0].url, '/v1/messages');

  // OpenAI 裸根域名自动补全 /v1/chat/completions
  const oaiRes = await callAiCompletion({
    provider: 'custom',
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${port}`,
    apiKey: 'k-test',
    model: 'gpt-x'
  }, { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(oaiRes.text, 'openai root ok');
  assert.equal(captured[1].url, '/v1/chat/completions');

  // 日期越界与非法干支覆盖校验
  assert.throws(() => buildCalendarInfo({ datetime: '2026-02-30T12:00:00' }), /无效公历日期/);
  assert.throws(() => buildCalendarInfo({ ganzhiOverride: { dayGanZhi: '甲X' } }), /无效的日干支/);

  // 同角色连续消息自动合并
  const chart = divine({ mode: 'liuyao', lines: [7, 8, 7, 8, 7, 8], datetime: '2026-05-03T10:00:00+08:00', seed: 'alt-role' });
  const built = buildDirectReadingMessages(chart, { version: 1, config: DEFAULT_STRATEGY_CONFIG }, {
    history: [{ role: 'user', content: '同角色历史提问' }],
    followUpQuestion: '紧跟追问'
  });
  for (let i = 1; i < built.messages.length; i++) {
    assert.notEqual(built.messages[i].role, built.messages[i - 1].role, 'buildDirectReadingMessages 不得出现相邻同角色消息');
  }

  // SSE 流式错误、空回复拒收及 stream_options.include_usage 自动注入校验
  const sseRequests = [];
  const sseServer = createServer(async (req, res) => {
    const sseChunks = [];
    for await (const c of req) sseChunks.push(c);
    sseRequests.push({
      url: req.url,
      body: JSON.parse(Buffer.concat(sseChunks).toString('utf8') || '{}')
    });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (req.url.includes('empty')) res.end('data: [DONE]\n\n');
    else res.end('data: {"error":{"message":"mock sse err"}}\n\n');
  });
  await new Promise((r) => sseServer.listen(0, '127.0.0.1', r));
  t.after(() => {
    sseServer.closeAllConnections?.();
    return new Promise((r) => sseServer.close(() => r()));
  });
  const sp = sseServer.address().port;
  await assert.rejects(() => streamAiCompletion({
    provider: 'custom',
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${sp}/err/chat/completions`,
    apiKey: 'k-test',
    model: 'gpt-x'
  }, { messages: [{ role: 'user', content: 'hi' }] }), /mock sse err/);
  await assert.rejects(() => streamAiCompletion({
    provider: 'custom',
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${sp}/empty/chat/completions`,
    apiKey: 'k-test',
    model: 'gpt-x'
  }, { messages: [{ role: 'user', content: 'hi' }] }), /未返回有效内容/);
  assert.deepEqual(sseRequests[0]?.body?.stream_options, { include_usage: true });
});

test('离线对齐-6：离线引擎三派策略对齐、12位 chartId 与畸形客户端配置容错', async (t) => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const file = String(url).replace(/^\.\/data\//, '');
    const content = readFileSync(join(ROOT, 'src', 'data', file), 'utf8');
    return { ok: true, json: async () => JSON.parse(content) };
  };
  t.after(() => { globalThis.fetch = origFetch; });

  await ensureOfflineData('./data');
  const chart = await divineOffline({
    mode: 'liuyao',
    lines: [9, 8, 9, 8, 7, 8],
    datetime: '2026-05-03T10:00:00+08:00',
    category: 'wealth',
    strategy: {
      id: 1,
      version: 2,
      name: '测试加权策略',
      config: {
        ...DEFAULT_STRATEGY_CONFIG,
        zhouyiStrategy: { includeMutualAndOpposite: true, emphasizeXiangzhuan: true, gaodaoModernContext: true }
      }
    }
  });
  assert.match(chart.chartId, /^YJ-\d{8}-[0-9A-F]{12}$/, '离线引擎 chartId 应使用 12 位高熵十六进制后缀');

  const zyChart = await divineOffline({
    mode: 'zhouyi',
    lines: [9, 7, 8, 7, 8, 7],
    datetime: '2026-05-03T10:00:00+08:00',
    strategy: {
      id: 1,
      version: 2,
      name: '周易全维策略',
      config: DEFAULT_STRATEGY_CONFIG
    }
  });
  assert.ok(zyChart.zhouyi.diagnosis.evidenceChain.some((e) => e.title.includes('互、错、综')), '离线周易引擎应响应 includeMutualAndOpposite');
  assert.ok(zyChart.zhouyi.diagnosis.evidenceChain.some((e) => e.title.includes('高岛易断')), '离线周易引擎应响应 gaodaoModernContext');

  // localStorage 损坏容错
  const removed = [];
  const res = resolveClientServerSettings({
    platform: 'android-apk',
    runtimeMode: 'offline',
    origin: 'https://appassets.androidplatform.net',
    defaultServerUrl: 'https://default.example.com',
    storage: {
      getItem: () => '{broken-json',
      removeItem: (k) => removed.push(k)
    }
  });
  assert.equal(res.serverUrl, 'https://default.example.com');
  assert.deepEqual(removed, ['yijing_client_server_v1']);
});

test('发行与桌面端契约-7：多端版本号统一、Android 安全基线、Workflow SHA 锁定与 CSS/SW 契约', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const tauriConf = JSON.parse(readFileSync(join(ROOT, 'packaging/tauri/src-tauri/tauri.conf.json'), 'utf8'));
  const tauriPkg = JSON.parse(readFileSync(join(ROOT, 'packaging/tauri/package.json'), 'utf8'));
  const tauriLock = JSON.parse(readFileSync(join(ROOT, 'packaging/tauri/package-lock.json'), 'utf8'));
  const cargoToml = readFileSync(join(ROOT, 'packaging/tauri/src-tauri/Cargo.toml'), 'utf8');
  const cargoLock = readFileSync(join(ROOT, 'packaging/tauri/src-tauri/Cargo.lock'), 'utf8');
  const gradle = readFileSync(join(ROOT, 'packaging/android/app/build.gradle.kts'), 'utf8');
  const manifest = readFileSync(join(ROOT, 'packaging/android/app/src/main/AndroidManifest.xml'), 'utf8');
  const mainKt = readFileSync(join(ROOT, 'packaging/android/app/src/main/java/com/yijing/divination/MainActivity.kt'), 'utf8');
  const releaseYml = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');
  const styles = readFileSync(join(ROOT, 'web/styles.css'), 'utf8');

  const expectedVersion = pkg.version;
  const expectedVersionCode = versionCode(expectedVersion);
  const escapedVersion = expectedVersion.replace(/\./g, '\\.');

  assert.equal(tauriConf.version, expectedVersion);
  assert.equal(tauriPkg.version, expectedVersion);
  assert.equal(tauriLock.version, expectedVersion);
  assert.equal(tauriLock.packages[''].version, expectedVersion);
  assert.match(cargoToml, new RegExp(`version = "${escapedVersion}"`));
  assert.match(cargoLock, new RegExp(`name = "yijing-divination-desktop"\\r?\\nversion = "${escapedVersion}"`));
  assert.match(gradle, new RegExp(`\\.orElse\\("${escapedVersion}"\\)`));
  assert.match(gradle, new RegExp(`\\.orElse\\(${expectedVersionCode}\\)`));
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(mainKt, /fun saveFile\(/);
  assert.match(mainKt, /onShowFileChooser/);
  assert.match(mainKt, /__yijingCloseTopOverlay/);
  assert.match(releaseYml, /actions\/cache@[0-9a-f]{40}/);
  assert.match(styles, /color-scheme:\s*light/);
  assert.match(styles, /color-scheme:\s*dark/);
});

test('Android 签名校验脚本-8：优先选择稳定 build-tools、兼容 v3.1/多方案同证书并拦截篡改', { skip: process.platform === 'win32' }, (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-verify-apk-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const fakeApk = join(workDir, 'app-release.apk');
  writeFileSync(fakeApk, 'mock-apk');
  const scriptPath = join(ROOT, 'packaging', 'scripts', 'verify-android-release.sh');
  const expectedDigest = 'a32a43cd459f7ce6b82c552f5d876989d53e6af1c0b2d35fb677b51a1dc4f0e5';
  const colonizedDigest = expectedDigest.toUpperCase().match(/.{2}/g).join(':');

  const createMockTools = (sdkRoot, ver, reportText) => {
    const dir = join(sdkRoot, 'build-tools', ver);
    mkdirSync(dir, { recursive: true });
    const signerPath = join(dir, 'apksigner');
    const aaptPath = join(dir, 'aapt');
    writeFileSync(signerPath, `#!/usr/bin/env bash\ncat <<'EOF'\n${reportText}\nEOF\n`);
    writeFileSync(aaptPath, "#!/usr/bin/env bash\necho \"package: name='com.yijing.divination' versionCode='10301' versionName='1.3.1' platformBuildVersionName='15'\"\n");
    chmodSync(signerPath, 0o755);
    chmodSync(aaptPath, 0o755);
  };

  // 1. 当 34.0.0 与 37.0.0 并存时优先选用稳定版 34.0.0，且兼容带冒号大写期望指纹
  const sdk1 = join(workDir, 'sdk1');
  createMockTools(sdk1, '37.0.0', 'Signer #1 certificate SHA-256 digest: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  createMockTools(sdk1, '34.0.0', `Signer #1 certificate SHA-256 digest: ${expectedDigest}`);
  const out1 = execFileSync('bash', [scriptPath, fakeApk], {
    encoding: 'utf8',
    env: { ...process.env, ANDROID_HOME: sdk1, EXPECTED_CERT_SHA256: colonizedDigest, RELEASE_VERSION: '1.3.1', VERSION_CODE: '10301' }
  });
  assert.match(out1, /build-tools: 34\.0\.0/);

  // 2. 兼容 v3.1 Signer (minSdkVersion=...) 多段同指纹输出
  const sdk2 = join(workDir, 'sdk2');
  createMockTools(
    sdk2,
    '36.1.0',
    `Signer (minSdkVersion=33, maxSdkVersion=2147483647) certificate SHA-256 digest: ${expectedDigest}\nSigner (minSdkVersion=24, maxSdkVersion=32) certificate SHA-256 digest: ${expectedDigest}`
  );
  const out2 = execFileSync('bash', [scriptPath, fakeApk], {
    encoding: 'utf8',
    env: { ...process.env, ANDROID_HOME: sdk2, EXPECTED_CERT_SHA256: expectedDigest, RELEASE_VERSION: '1.3.1', VERSION_CODE: '10301' }
  });
  assert.match(out2, /build-tools: 36\.1\.0/);

  // 3. 拦截多签名人或指纹不匹配并输出诊断详情
  const sdkBad = join(workDir, 'sdkBad');
  createMockTools(
    sdkBad,
    '35.0.1',
    `Signer #1 certificate SHA-256 digest: ${expectedDigest}\nSigner #2 certificate SHA-256 digest: ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff`
  );
  assert.throws(() => execFileSync('bash', [scriptPath, fakeApk], {
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...process.env, ANDROID_HOME: sdkBad, EXPECTED_CERT_SHA256: expectedDigest, RELEASE_VERSION: '1.3.1', VERSION_CODE: '10301' }
  }), /Unexpected signing certificate or signer count \(build-tools: 35\.0\.1\)/);
});
