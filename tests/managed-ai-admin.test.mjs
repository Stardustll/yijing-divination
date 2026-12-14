import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/db/database.mjs';
import { getBeijingDayStartIso, sanitizeSecretText, SCHEMA_VERSION } from '../src/db/schema.mjs';
import { createAppServer } from '../src/server.mjs';

process.env.YIJING_ADMIN_PASSWORD = 'AdminPassword#2026';

/**
 * 发送 JSON HTTP 请求并返回状态码、解析体、原始文本与响应头。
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
 * 启动绑定随机回环端口的应用服务器实例。
 *
 * @param {object} [opts] createAppServer 配置
 * @returns {Promise<{ server: import('node:http').Server, baseUrl: string, close: () => Promise<void> }>} 服务句柄
 */
async function startApp(opts = {}) {
  const server = createAppServer({ dbPath: ':memory:', runtimeMode: 'web-server', rateLimit: false, ...opts });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    }
  };
}

/**
 * 启动本地 OpenAI 兼容模拟上游服务器，用于验证托管 AI 连通探测、模型拉取、同步与 SSE 流式解卦及错误密钥脱敏。
 *
 * @returns {Promise<{ baseUrl: string, requests: Array<object>, close: () => Promise<void> }>} 模拟上游句柄
 */
async function startMockUpstream() {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw.trim().startsWith('{') ? JSON.parse(raw) : null;
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body });

    if (req.url === '/fail/chat/completions') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid Bearer sk-upstream-leak-987654321 and ?key=secret_query_tok' }));
      return;
    }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-pro' }, { id: 'mock-flash' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      if (body?.stream === true) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: '【托管流式】' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: '用神旺相，诸事顺遂。' } }], usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: body?.model || 'mock-pro',
        choices: [{ message: { content: '连接正常 · 托管解卦主线清朗。' } }],
        usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 }
      }));
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    }
  };
}

test('托管AI-1：Schema v1→v2 无损迁移、敏感文本脱敏与北京时间零点计算', (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-schema-v2-'));
  let db = null;
  let checkRaw = null;
  t.after(() => {
    try { checkRaw?.close(); } finally { db?.close(); }
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const dbPath = join(workDir, 'v1.db');

  // 构造典型 v1 库（缺少 v2 新增列与三张新表）
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE ai_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL DEFAULT 'local',
      name TEXT NOT NULL,
      provider TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      temperature REAL DEFAULT NULL,
      max_tokens INTEGER NOT NULL DEFAULT 8192,
      context_window INTEGER NOT NULL DEFAULT 1048576,
      max_output_tokens INTEGER NOT NULL DEFAULT 8192,
      reasoning_effort TEXT NOT NULL DEFAULT 'auto',
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      UNIQUE(owner_id, name)
    );
    INSERT INTO ai_configs (owner_id, name, provider, base_url, api_key, model, is_active, created_at, updated_at)
    VALUES ('__global_ai__', '旧版托管', 'openai', 'https://api.example.com/v1', 'sk-legacy-secret-1234', 'gpt-5', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    PRAGMA user_version = 1;
  `);
  raw.close();

  db = createDatabase(dbPath);

  checkRaw = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(Number(checkRaw.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  const cols = new Set(checkRaw.prepare('PRAGMA table_info(ai_configs)').all().map((c) => c.name));
  for (const col of ['enabled', 'distribution_scope', 'target_user_ids_json', 'description', 'last_tested_at', 'last_test_ok', 'last_test_latency_ms', 'last_test_error']) {
    assert.ok(cols.has(col), `v1→v2 迁移后 ai_configs 必须包含列 ${col}`);
  }
  const tables = new Set(checkRaw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  for (const tbl of ['user_ai_preferences', 'ai_usage_logs', 'announcements']) {
    assert.ok(tables.has(tbl), `v1→v2 迁移后必须存在表 ${tbl}`);
  }
  const globals = db.listGlobalAiConfigs();
  assert.equal(globals.length, 1);
  assert.equal(globals[0].name, '旧版托管');
  assert.equal(globals[0].enabled, true);
  assert.equal(globals[0].distributionScope, 'all_users');
  assert.equal(globals[0].hasApiKey, true);
  assert.ok(!globals[0].apiKey.includes('sk-legacy-secret-1234'), '升级后历史明文密钥不得明文返回');

  const scrubbed = sanitizeSecretText('Failed Bearer abcdef123456 at https://x/v1?key=AIzaSyAbCdEfGhIjKlMnOpQr with sk-1234567890abcdef');
  assert.ok(!scrubbed.includes('abcdef123456'));
  assert.ok(!scrubbed.includes('AIzaSyAbCdEfGhIjKlMnOpQr'));
  assert.ok(!scrubbed.includes('sk-1234567890abcdef'));

  assert.equal(
    getBeijingDayStartIso(Date.parse('2026-12-14T08:30:00.000Z')),
    '2026-12-13T16:00:00.000Z',
    '北京时间 16:30 的当日零点应为前一日 UTC 16:00'
  );
  assert.equal(
    getBeijingDayStartIso(Date.parse('2026-12-14T16:05:00.000Z')),
    '2026-12-14T16:00:00.000Z',
    '北京时间次日 00:05 的当日零点应切换至当日 UTC 16:00'
  );
});

test('托管AI-2：分发范围、唯一激活态、安全脱敏红线、越权拦截与通道切换', async (t) => {
  const upstream = await startMockUpstream();
  const app = await startApp();
  t.after(async () => {
    await app.close();
    await upstream.close();
  });

  const adminLogin = await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'AdminPassword#2026' }
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  const aliceReg = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'alice_ai', email: 'alice_ai@test.com', password: 'Password123', displayName: '甲易友' }
  });
  const bobReg = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'bob_ai', email: 'bob_ai@test.com', password: 'Password123', displayName: '乙易友' }
  });
  const aliceId = aliceReg.data.user.id;
  const aliceToken = aliceReg.data.token;
  const bobToken = bobReg.data.token;

  // RBAC 鉴权：未登录 401，普通用户 403
  assert.equal((await reqJson(app.baseUrl, '/api/admin/ai/configs')).status, 401);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/ai/policy')).status, 401);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/announcements')).status, 401);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/ai/configs', { token: aliceToken })).status, 403);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/ai/policy', { token: aliceToken })).status, 403);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/announcements', { token: aliceToken })).status, 403);

  // selected_users 无目标用户必须拒绝
  const badTargeted = await reqJson(app.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '空目标定向通道',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: 'sk-empty-target-123456',
      model: 'mock-pro',
      distributionScope: 'selected_users',
      targetUserIds: []
    }
  });
  assert.equal(badTargeted.status, 400);

  // 创建全员、定向（仅 alice）、仅管理员三条托管通道
  const keyAll = 'sk-admin-all-secret-99998888';
  const keyAlice = 'sk-admin-alice-secret-77776666';
  const keyAdmin = 'sk-admin-only-secret-55554444';

  const resAll = await reqJson(app.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '全员默认通道',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: keyAll,
      model: 'mock-pro',
      distributionScope: 'all_users',
      description: '面向全体易友的默认解卦服务',
      isActive: true
    }
  });
  assert.equal(resAll.status, 200);
  const allId = resAll.data.config.id;
  assert.ok(!resAll.text.includes(keyAll), '管理员创建响应不得包含明文 API Key');
  assert.ok(resAll.data.config.apiKey.includes('****'), '管理员列表应展示脱敏掩码');

  const resTargeted = await reqJson(app.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '甲易友专属通道',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: keyAlice,
      model: 'mock-flash',
      distributionScope: 'selected_users',
      targetUserIds: [aliceId],
      description: 'VIP 专属高速通道'
    }
  });
  assert.equal(resTargeted.status, 200);
  const targetedId = resTargeted.data.config.id;
  assert.equal(resTargeted.data.config.targetUsers.length, 1);
  assert.equal(resTargeted.data.config.targetUsers[0].username, 'alice_ai');

  const resAdminOnly = await reqJson(app.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '管理员内部通道',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: keyAdmin,
      model: 'mock-pro',
      distributionScope: 'admins_only'
    }
  });
  assert.equal(resAdminOnly.status, 200);
  const adminOnlyId = resAdminOnly.data.config.id;

  // 管理员拉取模型、草稿测连与持久化测连（含错误脱敏）
  const adminModels = await reqJson(app.baseUrl, '/api/admin/ai/models', {
    method: 'POST',
    token: adminToken,
    body: { id: allId }
  });
  assert.equal(adminModels.status, 200);
  assert.equal(adminModels.data.ok, true);
  assert.deepEqual(adminModels.data.models, ['mock-pro', 'mock-flash']);

  const adminDraftTest = await reqJson(app.baseUrl, '/api/admin/ai/test', {
    method: 'POST',
    token: adminToken,
    body: { id: allId, model: 'mock-flash' }
  });
  assert.equal(adminDraftTest.status, 200);
  assert.equal(adminDraftTest.data.ok, true);

  const adminPersistTest = await reqJson(app.baseUrl, `/api/admin/ai/configs/${allId}/test`, {
    method: 'POST',
    token: adminToken
  });
  assert.equal(adminPersistTest.status, 200);
  assert.equal(adminPersistTest.data.ok, true);
  assert.equal(adminPersistTest.data.config.lastTestOk, true);
  assert.ok(adminPersistTest.data.config.lastTestedAt);
  assert.equal(adminPersistTest.data.stats.healthyManagedConfigs, 1);

  // 测试失败时错误脱敏持久化
  const failCfg = await reqJson(app.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '故障测试通道',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/fail`,
      apiKey: 'sk-fail-key-11223344',
      model: 'mock-pro',
      distributionScope: 'admins_only'
    }
  });
  const failTest = await reqJson(app.baseUrl, `/api/admin/ai/configs/${failCfg.data.config.id}/test`, {
    method: 'POST',
    token: adminToken
  });
  assert.equal(failTest.status, 200);
  assert.equal(failTest.data.ok, false);
  assert.equal(failTest.data.config.lastTestOk, false);
  assert.ok(!failTest.text.includes('sk-upstream-leak-987654321'), '测试失败错误必须清洗上游泄漏的 Bearer/sk 密钥');
  assert.ok(!failTest.text.includes('secret_query_tok'), '测试失败错误必须清洗 URL key 参数');

  // 验证 alice 可见性与优先级（定向通道优先于全员默认，且唯一 isActive:true）
  const aliceConfigs = await reqJson(app.baseUrl, '/api/ai/configs', { token: aliceToken });
  assert.equal(aliceConfigs.status, 200);
  assert.equal(aliceConfigs.data.items.length, 2);
  assert.equal(aliceConfigs.data.items.filter((c) => c.isActive).length, 1, '用户列表至多 1 条 isActive:true');
  const aliceActive = aliceConfigs.data.items.find((c) => c.isActive);
  assert.equal(aliceActive.id, targetedId, '定向下发通道应优先于全员默认通道');
  assert.equal(aliceActive.managedScopeLabel, '定向下发');
  assert.equal(aliceConfigs.data.aiStatus.source, 'managed');
  assert.equal(aliceConfigs.data.aiStatus.isManaged, true);
  assert.equal(Object.hasOwn(aliceConfigs.data.aiStatus, 'maxOutputTokens'), false);
  assert.equal(Object.hasOwn(aliceConfigs.data.aiStatus, 'maxTokens'), false);

  // 安全红线：普通用户侧响应绝不暴露密钥、掩码、baseUrl 或 targetUserIds
  for (const secret of [keyAll, keyAlice, keyAdmin, '****', upstream.baseUrl, aliceId]) {
    assert.ok(!aliceConfigs.text.includes(secret), `普通用户 /api/ai/configs 不得包含敏感字段: ${secret}`);
  }
  for (const item of aliceConfigs.data.items) {
    assert.equal(item.apiKey, '');
    assert.equal(item.baseUrl, '');
    assert.equal(item.isGlobal, true);
    assert.equal(item.isManaged, true);
    assert.equal(item.readOnly, true);
    assert.equal(Object.hasOwn(item, 'targetUserIds'), false);
  }

  // 验证 bob 仅可见全员通道，访问未授权通道与拉取托管模型均返回 403
  const bobConfigs = await reqJson(app.baseUrl, '/api/ai/configs', { token: bobToken });
  assert.equal(bobConfigs.data.items.length, 1);
  assert.equal(bobConfigs.data.items[0].id, allId);
  assert.equal(bobConfigs.data.items[0].isActive, true);
  assert.equal((await reqJson(app.baseUrl, `/api/ai/configs/${targetedId}/activate`, { method: 'POST', token: bobToken })).status, 403);
  assert.equal((await reqJson(app.baseUrl, `/api/ai/configs/${adminOnlyId}/activate`, { method: 'POST', token: bobToken })).status, 403);
  assert.equal((await reqJson(app.baseUrl, '/api/ai/test', { method: 'POST', token: bobToken, body: { id: targetedId } })).status, 403);
  assert.equal((await reqJson(app.baseUrl, '/api/ai/models', { method: 'POST', token: aliceToken, body: { id: allId } })).status, 403);
  assert.equal((await reqJson(app.baseUrl, '/api/ai/models', { method: 'POST', token: bobToken, body: {} })).status, 403);

  // 尝试借托管 ID 重定向 baseUrl 到恶意地址，必须强制锁定为库中托管端点
  const reqCountBefore = upstream.requests.length;
  const hijackTest = await reqJson(app.baseUrl, '/api/ai/test', {
    method: 'POST',
    token: bobToken,
    body: { id: allId, baseUrl: 'http://127.0.0.1:9/evil', provider: 'custom' }
  });
  assert.equal(hijackTest.status, 200);
  assert.equal(hijackTest.data.ok, true, '托管配置必须锁定库中 baseUrl 而不受调用方篡改');
  assert.equal(upstream.requests.length, reqCountBefore + 1);
  assert.equal(upstream.requests.at(-1).auth, `Bearer ${keyAll}`);

  // bob 新增个人配置 -> 个人配置唯一激活 -> 管理员用户列表仅展示“用户自配 AI”不泄露私有配置名/模型
  const bobPersonal = await reqJson(app.baseUrl, '/api/ai/configs', {
    method: 'POST',
    token: bobToken,
    body: {
      name: '我的私密通道',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: 'sk-bob-private-key-123456',
      model: 'secret-private-model',
      isActive: true
    }
  });
  assert.equal(bobPersonal.status, 200);
  assert.equal(bobPersonal.data.items.filter((c) => c.isActive).length, 1, '新增个人激活配置后仍须至多 1 条 isActive:true');
  assert.equal(bobPersonal.data.aiStatus.source, 'personal');
  assert.equal(bobPersonal.data.aiStatus.isManaged, false);

  const adminUsersRes = await reqJson(app.baseUrl, '/api/admin/users', { token: adminToken });
  const bobRow = adminUsersRes.data.items.find((u) => u.username === 'bob_ai');
  const aliceRow = adminUsersRes.data.items.find((u) => u.username === 'alice_ai');
  assert.equal(bobRow.aiAccessMode, 'personal');
  assert.equal(bobRow.aiEffectiveLabel, '用户自配 AI');
  assert.ok(!adminUsersRes.text.includes('secret-private-model'), '管理员用户列表不得泄露用户私有模型名');
  assert.ok(!adminUsersRes.text.includes('我的私密通道'), '管理员用户列表不得泄露用户私有配置名');
  assert.equal(aliceRow.aiAccessMode, 'managed_targeted');
  assert.equal(aliceRow.aiEffectiveLabel, '托管 · 甲易友专属通道');

  // bob 主动切回托管通道，不删个人配置也能无缝切换
  const switchBack = await reqJson(app.baseUrl, `/api/ai/configs/${allId}/activate`, {
    method: 'POST',
    token: bobToken
  });
  assert.equal(switchBack.status, 200);
  assert.equal(switchBack.data.aiStatus.source, 'managed');
  assert.equal(switchBack.data.aiStatus.id, allId);
  assert.equal(switchBack.data.items.filter((c) => c.isActive).length, 1);

  // 账号导出与同步快照绝不含托管配置或管理员密钥
  const bobExport = await reqJson(app.baseUrl, '/api/account/export', { token: bobToken });
  assert.equal(bobExport.status, 200);
  assert.ok(!bobExport.text.includes(keyAll));
  assert.equal(bobExport.data.aiConfigs.every((c) => !c.isGlobal && !c.isManaged), true);
  const bobSnap = await reqJson(app.baseUrl, '/api/sync/snapshot', { token: bobToken });
  assert.equal(bobSnap.status, 200);
  assert.ok(!bobSnap.text.includes(keyAll));

  // 管理员局部停用 -> 普通用户立即失效；再次 activate 自动重新启用
  const disableAll = await reqJson(app.baseUrl, `/api/admin/ai/configs/${allId}`, {
    method: 'PUT',
    token: adminToken,
    body: { enabled: false }
  });
  assert.equal(disableAll.status, 200);
  assert.equal(disableAll.data.config.enabled, false);
  const bobAfterDisable = await reqJson(app.baseUrl, '/api/ai/configs', { token: bobToken });
  assert.equal(bobAfterDisable.data.items.some((c) => c.id === allId), false);
  assert.equal((await reqJson(app.baseUrl, `/api/ai/configs/${allId}/activate`, { method: 'POST', token: bobToken })).status, 403);

  const reEnableAll = await reqJson(app.baseUrl, `/api/admin/ai/configs/${allId}/activate`, {
    method: 'POST',
    token: adminToken
  });
  assert.equal(reEnableAll.status, 200);
  assert.equal(reEnableAll.data.config.enabled, true);
  assert.equal(reEnableAll.data.config.isActive, true);
});

test('托管AI-3：强制托管模式、每日配额429限流、管理员豁免、用量统计、总览备份与审计日志', async (t) => {
  const upstream = await startMockUpstream();
  const app = await startApp();
  t.after(async () => {
    await app.close();
    await upstream.close();
  });

  const adminToken = (await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'AdminPassword#2026' }
  })).data.token;

  const userReg = await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'quota_user', password: 'Password123', displayName: '配额易友' }
  });
  const userToken = userReg.data.token;

  const personal = await reqJson(app.baseUrl, '/api/ai/configs', {
    method: 'POST',
    token: userToken,
    body: {
      name: '个人自配',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: 'sk-user-personal-123456',
      model: 'mock-pro',
      isActive: true
    }
  });
  const personalId = personal.data.config.id;

  const managedSecret = 'sk-managed-quota-secret-6666';
  const managedRes = await reqJson(app.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '主力托管引擎',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: managedSecret,
      model: 'mock-pro',
      distributionScope: 'all_users',
      isActive: true
    }
  });
  const managedId = managedRes.data.config.id;

  // 开启强制托管 + 单用户每日限额 1 次
  const policyRes = await reqJson(app.baseUrl, '/api/admin/ai/policy', {
    method: 'PUT',
    token: adminToken,
    body: { enabled: true, allowUserCustomAi: false, dailyLimitPerUser: 1 }
  });
  assert.equal(policyRes.status, 200);
  assert.equal(policyRes.data.policy.allowUserCustomAi, false);
  assert.equal(policyRes.data.policy.dailyLimitPerUser, 1);

  // 普通用户无法新增/激活个人配置或传入内联自定义配置
  assert.equal((await reqJson(app.baseUrl, '/api/ai/configs', {
    method: 'POST',
    token: userToken,
    body: { name: '新自配', provider: 'openai', baseUrl: `${upstream.baseUrl}/v1`, apiKey: 'sk-x', model: 'mock-pro' }
  })).status, 403);
  assert.equal((await reqJson(app.baseUrl, `/api/ai/configs/${personalId}/activate`, { method: 'POST', token: userToken })).status, 403);
  assert.equal((await reqJson(app.baseUrl, '/api/ai/models', { method: 'POST', token: userToken, body: { provider: 'openai', baseUrl: `${upstream.baseUrl}/v1` } })).status, 403);

  // 起卦后执行托管解卦：内联自配被拒 403，默认托管第 1 次成功，第 2 次触发 429 MANAGED_AI_QUOTA_EXCEEDED
  const cast = await reqJson(app.baseUrl, '/api/divine', {
    method: 'POST',
    token: userToken,
    body: { mode: 'liuyao', method: 'manual', lines: [7, 8, 9, 7, 8, 7], question: '测托管配额' }
  });
  const chartId = cast.data.chartId;

  const inlineDenied = await reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: userToken,
    body: { chartId, aiConfig: { provider: 'openai', baseUrl: `${upstream.baseUrl}/v1`, apiKey: 'sk-inline', model: 'mock-pro' } }
  });
  assert.equal(inlineDenied.status, 403);

  const firstRun = await reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: userToken,
    body: { chartId }
  });
  assert.equal(firstRun.status, 200);
  assert.equal(firstRun.data.isManaged, true);
  assert.equal(firstRun.data.managedQuota.dailyLimit, 1);
  assert.equal(firstRun.data.managedQuota.usedToday, 1);
  assert.equal(firstRun.data.managedQuota.remaining, 0);
  assert.ok(!firstRun.text.includes(managedSecret));

  const secondRunSync = await reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: userToken,
    body: { chartId, followUpQuestion: '二次追问' }
  });
  assert.equal(secondRunSync.status, 429);
  assert.equal(secondRunSync.data.code, 'MANAGED_AI_QUOTA_EXCEEDED');
  assert.equal(secondRunSync.data.quota.remaining, 0);

  const secondRunStream = await reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: userToken,
    body: { chartId, stream: true }
  });
  assert.equal(secondRunStream.status, 429);
  assert.equal(secondRunStream.data.code, 'MANAGED_AI_QUOTA_EXCEEDED');

  // 管理员不受每日配额限制
  const adminCast = await reqJson(app.baseUrl, '/api/divine', {
    method: 'POST',
    token: adminToken,
    body: { mode: 'meihua', method: 'numbers', numbers: [3, 6, 2], question: '管理员不限额度测试' }
  });
  const adminRun1 = await reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: adminToken,
    body: { chartId: adminCast.data.chartId }
  });
  const adminRun2 = await reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: adminToken,
    body: { chartId: adminCast.data.chartId, followUpQuestion: '二次追问' }
  });
  assert.equal(adminRun1.status, 200);
  assert.equal(adminRun2.status, 200);
  assert.equal(adminRun2.data.managedQuota.remaining, null);

  // 管理台统计、总览、全站备份与审计日志验证
  const adminList = await reqJson(app.baseUrl, '/api/admin/ai/configs', { token: adminToken });
  assert.equal(adminList.data.stats.callsToday, 3);
  assert.equal(adminList.data.stats.calls7d, 3);
  assert.equal(adminList.data.stats.activeUsersToday, 2);
  assert.equal(adminList.data.stats.coveredByManagedUsers, 2);
  assert.equal(adminList.data.items[0].usageToday, 3);

  const overview = await reqJson(app.baseUrl, '/api/admin/overview', { token: adminToken });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.aiPolicy.dailyLimitPerUser, 1);
  assert.equal(overview.data.managedAi.defaultConfigName, '主力托管引擎');
  assert.equal(overview.data.managedAi.callsToday, 3);
  assert.equal(typeof overview.data.activeAnnouncementsCount, 'number');
  assert.equal(typeof overview.data.vaultActive, 'boolean');

  const backup = await reqJson(app.baseUrl, '/api/admin/backup', { token: adminToken });
  assert.equal(backup.status, 200);
  assert.equal(backup.data.aiPolicy.dailyLimitPerUser, 1);
  assert.ok(Array.isArray(backup.data.announcements));
  assert.ok(!backup.text.includes(managedSecret));
  assert.equal(backup.data.aiConfigs.every((c) => c.isGlobal === true), true);

  // 删除托管配置应级联清理偏好并记录审计日志；且本地规则回退绝不扣减托管配额或写入托管用量
  const localRuleManaged = await reqJson(app.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '托管本地规则引擎',
      provider: 'local-rule',
      model: 'classical-rule-engine',
      distributionScope: 'all_users'
    }
  });
  assert.equal(localRuleManaged.status, 200);
  const localRuleRun = await reqJson(app.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    token: userToken,
    body: { chartId, aiConfigId: localRuleManaged.data.config.id, allowLocalFallback: true }
  });
  assert.equal(localRuleRun.status, 200);
  assert.equal(localRuleRun.data.usedFallback, true);
  assert.equal(localRuleRun.data.isManaged, false);
  assert.equal(localRuleRun.data.managedQuota.usedToday, 1, '本地规则回退不得扣减当日托管配额');
  const statsAfterFallback = await reqJson(app.baseUrl, '/api/admin/ai/configs', { token: adminToken });
  assert.equal(statsAfterFallback.data.stats.callsToday, 3, '本地规则回退不得计入托管调用统计');
  await reqJson(app.baseUrl, `/api/admin/ai/configs/${localRuleManaged.data.config.id}`, {
    method: 'DELETE',
    token: adminToken
  });

  const delRes = await reqJson(app.baseUrl, `/api/admin/ai/configs/${managedId}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.deleted, true);

  const auditRes = await reqJson(app.baseUrl, '/api/admin/audit-logs?limit=50', { token: adminToken });
  const actions = new Set(auditRes.data.items.map((i) => i.action));
  assert.ok(actions.has('admin.ai_config_upsert'));
  assert.ok(actions.has('admin.ai_policy_update'));
  assert.ok(actions.has('admin.ai_config_delete'));
  assert.ok(!auditRes.text.includes(managedSecret), '审计日志严禁记录明文 API Key');
});

test('托管AI-4：系统公告 CRUD、时间窗/受众精准过滤、置顶排序与审计日志', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const adminToken = (await reqJson(app.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'AdminPassword#2026' }
  })).data.token;
  const userToken = (await reqJson(app.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'ann_user', password: 'Password123' }
  })).data.token;

  // 参数校验
  assert.equal((await reqJson(app.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: { title: '空内容', content: '   ' }
  })).status, 400);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: {
      title: '倒挂时间窗',
      content: '测试时间窗校验',
      startsAt: '2026-12-20T00:00:00.000Z',
      expiresAt: '2026-12-10T00:00:00.000Z'
    }
  })).status, 400);

  const aAllPinned = await reqJson(app.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: { title: '全员置顶公告', content: '全站统一 AI 服务已升级。', level: 'success', audience: 'all', pinned: true }
  });
  const aAuth = await reqJson(app.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: { title: '已登录专享', content: '云端同步已支持跨端续传。', level: 'info', audience: 'authenticated' }
  });
  const aUsers = await reqJson(app.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: { title: '普通易友提示', content: '今日托管额度已重置。', level: 'warning', audience: 'users' }
  });
  await reqJson(app.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: { title: '已过期公告', content: '旧版维护已完成。', audience: 'all', expiresAt: '2020-01-01T00:00:00.000Z' }
  });
  await reqJson(app.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: { title: '定时未生效', content: '下月发布预告。', audience: 'all', startsAt: '2099-01-01T00:00:00.000Z' }
  });
  const aDisabled = await reqJson(app.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: { title: '停用草稿', content: '暂不展示。', audience: 'all', enabled: false }
  });

  // 管理端状态筛选
  const listActive = await reqJson(app.baseUrl, '/api/admin/announcements?status=active', { token: adminToken });
  assert.equal(listActive.data.activeCount, 3);
  assert.equal(listActive.data.total, 3);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/announcements?status=expired', { token: adminToken })).data.total, 1);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/announcements?status=scheduled', { token: adminToken })).data.total, 1);
  assert.equal((await reqJson(app.baseUrl, '/api/admin/announcements?status=disabled', { token: adminToken })).data.total, 1);

  // 受众与置顶排序：游客仅见 all；普通用户见 all+authenticated+users；管理员见 all+authenticated
  const guestAnn = await reqJson(app.baseUrl, '/api/announcements');
  assert.equal(guestAnn.status, 200);
  assert.deepEqual(guestAnn.data.items.map((i) => i.id), [aAllPinned.data.announcement.id]);

  const guestMeta = await reqJson(app.baseUrl, '/api/meta');
  assert.equal(guestMeta.data.announcements.length, 1);
  assert.equal(guestMeta.data.announcements[0].id, aAllPinned.data.announcement.id);

  const userAnn = await reqJson(app.baseUrl, '/api/announcements', { token: userToken });
  assert.equal(userAnn.data.items.length, 3);
  assert.equal(userAnn.data.items[0].id, aAllPinned.data.announcement.id, '置顶公告必须排在首位');
  assert.ok(userAnn.data.items.some((i) => i.id === aAuth.data.announcement.id));
  assert.ok(userAnn.data.items.some((i) => i.id === aUsers.data.announcement.id));

  const adminAnn = await reqJson(app.baseUrl, '/api/announcements', { token: adminToken });
  assert.equal(adminAnn.data.items.length, 2);
  assert.equal(adminAnn.data.items.some((i) => i.id === aUsers.data.announcement.id), false);

  // 编辑与删除
  const updRes = await reqJson(app.baseUrl, `/api/admin/announcements/${aDisabled.data.announcement.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { enabled: true, title: '已启用公告' }
  });
  assert.equal(updRes.status, 200);
  assert.equal(updRes.data.announcement.effectiveStatus, 'active');

  const delRes = await reqJson(app.baseUrl, `/api/admin/announcements/${aDisabled.data.announcement.id}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.deleted, true);

  const audits = await reqJson(app.baseUrl, '/api/admin/audit-logs?limit=20', { token: adminToken });
  const actions = new Set(audits.data.items.map((i) => i.action));
  assert.ok(actions.has('admin.announcement_create'));
  assert.ok(actions.has('admin.announcement_update'));
  assert.ok(actions.has('admin.announcement_delete'));
});

test('托管AI-5：桌面连远端安全代理远端托管AI（同步/SSE流式/切换/测连）、零密钥落盘与离线公告降级', async (t) => {
  const upstream = await startMockUpstream();
  const cloudApp = await startApp({ runtimeMode: 'cloud-server' });
  const desktopApp = await startApp({ runtimeMode: 'desktop', cloudServerUrl: cloudApp.baseUrl });
  t.after(async () => {
    await desktopApp.close();
    await cloudApp.close();
    await upstream.close();
  });

  const adminToken = (await reqJson(cloudApp.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { account: 'admin', password: 'AdminPassword#2026' }
  })).data.token;

  const remoteKey = 'sk-cloud-only-managed-secret-999';
  const managed1 = await reqJson(cloudApp.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '云端主力托管',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: remoteKey,
      model: 'mock-pro',
      distributionScope: 'all_users',
      isActive: true
    }
  });
  const managed2 = await reqJson(cloudApp.baseUrl, '/api/admin/ai/configs', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '云端轻量托管',
      provider: 'openai',
      baseUrl: `${upstream.baseUrl}/v1`,
      apiKey: 'sk-cloud-only-lite-888',
      model: 'mock-flash',
      distributionScope: 'all_users'
    }
  });
  await reqJson(cloudApp.baseUrl, '/api/admin/announcements', {
    method: 'POST',
    token: adminToken,
    body: { title: '云端通知', content: '桌面端已自动接入云端托管 AI。', audience: 'authenticated', pinned: true }
  });

  await reqJson(cloudApp.baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username: 'desk_ai_user', password: 'Password123', displayName: '桌面易友' }
  });

  const connect = await reqJson(desktopApp.baseUrl, '/api/sync/connect', {
    method: 'POST',
    body: { remoteUrl: cloudApp.baseUrl, mode: 'login', account: 'desk_ai_user', password: 'Password123' }
  });
  assert.equal(connect.status, 200);
  assert.equal(connect.data.connected, true);

  // 桌面端 GET /api/ai/configs 与 /api/meta 自动合并远端托管通道与远端公告，绝不泄露密钥且不落盘
  const deskMeta = await reqJson(desktopApp.baseUrl, '/api/meta');
  assert.equal(deskMeta.status, 200);
  assert.equal(deskMeta.data.aiStatus.isManaged, true);
  assert.equal(deskMeta.data.aiStatus.remoteManaged, true);
  assert.equal(deskMeta.data.announcements.length, 1);
  assert.equal(deskMeta.data.announcements[0].title, '云端通知');
  assert.ok(!deskMeta.text.includes(remoteKey));

  const deskConfigs = await reqJson(desktopApp.baseUrl, '/api/ai/configs');
  assert.equal(deskConfigs.status, 200);
  assert.equal(deskConfigs.data.items.length, 2);
  assert.equal(deskConfigs.data.items.every((c) => c.remoteManaged === true && c.apiKey === '' && c.baseUrl === ''), true);
  assert.equal(deskConfigs.data.items.filter((c) => c.isActive).length, 1);
  assert.equal(desktopApp.server.db.listAiConfigs('local', { includeSecret: true }).length, 0, '远端托管密钥绝不可落盘桌面本地');

  // 桌面端切换远端托管通道与测连
  const deskSwitch = await reqJson(desktopApp.baseUrl, `/api/ai/configs/${managed2.data.config.id}/activate`, {
    method: 'POST',
    body: { remoteManaged: true }
  });
  assert.equal(deskSwitch.status, 200);
  assert.equal(deskSwitch.data.aiStatus.id, managed2.data.config.id);
  assert.equal(deskSwitch.data.aiStatus.remoteManaged, true);

  const deskTest = await reqJson(desktopApp.baseUrl, '/api/ai/test', {
    method: 'POST',
    body: { id: managed1.data.config.id, remoteManaged: true }
  });
  assert.equal(deskTest.status, 200);
  assert.equal(deskTest.data.ok, true);

  // 桌面端本地起卦（尚未同步至云端），直接发起同步与 SSE 流式解卦均透明透传远端托管 AI
  const localCast = await reqJson(desktopApp.baseUrl, '/api/divine', {
    method: 'POST',
    body: { mode: 'liuyao', method: 'manual', lines: [7, 8, 7, 9, 8, 8], question: '桌面端直连云端托管测试' }
  });
  const localChartId = localCast.data.chartId;

  const syncInterpret = await reqJson(desktopApp.baseUrl, '/api/ai/interpret', {
    method: 'POST',
    body: { chartId: localChartId }
  });
  assert.equal(syncInterpret.status, 200);
  assert.equal(syncInterpret.data.isManaged, true);
  assert.match(syncInterpret.data.interpretation, /托管解卦/);

  const streamRes = await fetch(`${desktopApp.baseUrl}/api/ai/interpret`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chartId: localChartId, followUpQuestion: '流式追问测试', stream: true })
  });
  assert.equal(streamRes.status, 200);
  assert.match(String(streamRes.headers.get('content-type') || ''), /text\/event-stream/);
  const sseText = await streamRes.text();
  assert.match(sseText, /event: delta/);
  assert.match(sseText, /【托管流式】/);
  assert.match(sseText, /event: done/);

  // 跨站请求绝不触发桌面远端代理
  const crossSiteAnn = await reqJson(desktopApp.baseUrl, '/api/announcements', {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }
  });
  assert.equal(crossSiteAnn.status, 200);
  assert.equal(crossSiteAnn.data.items.length, 0, '跨站请求不得借桌面 sidecar 代理拉取远端私有受众公告');

  // 远端离线时，桌面 GET /api/announcements 静默降级为 []
  await cloudApp.close();
  const offlineAnn = await reqJson(desktopApp.baseUrl, '/api/announcements');
  assert.equal(offlineAnn.status, 200);
  assert.deepEqual(offlineAnn.data, { ok: true, items: [] });
});
