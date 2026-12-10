import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../src/server.mjs';
import {
  DEFAULT_STRATEGY_CONFIG,
  computeStrategyDiff as computeBackendDiff,
  validateAndClampStrategyPatch as validateBackendPatch
} from '../src/ai/strategy-schema.mjs';
import {
  DEFAULT_STRATEGY_CONFIG as OFFLINE_DEFAULT_CONFIG,
  computeStrategyDiff as computeOfflineDiff,
  validateAndClampStrategyPatch as validateOfflinePatch
} from '../web/offline-engine.js';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));

/**
 * 向测试服务器发送 JSON 请求并返回状态码与解析后的响应体。
 *
 * @param {string} baseUrl 基础 URL
 * @param {string} path 路径
 * @param {object} [options] 请求选项
 * @returns {Promise<{ status: number, data: any }>} 响应结果
 */
async function requestJson(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  return { status: res.status, data };
}

/**
 * 启动绑定随机空闲端口的独立测试服务器。
 *
 * @param {string} dbPath SQLite 路径
 * @returns {Promise<{ server: import('node:http').Server, db: object, url: string, close: () => Promise<void> }>} 服务句柄
 */
async function startTestServer(dbPath) {
  const server = createAppServer({ dbPath, runtimeMode: 'web-server' });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  return {
    server,
    db: server.db,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose()))
  };
}

test('门禁ST-1：个人免验卦手动微调、多维提案搜索（含LIKE转义）、一键撤回与409漂移保护', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-st-personal-'));
  const dbPath = join(workDir, 'test.db');
  const srv = await startTestServer(dbPath);

  try {
    const baseUrl = srv.url;
    const reg = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'tuner_alice', password: 'Password123!', displayName: '调参易友' }
    });
    assert.equal(reg.status, 200);
    const token = reg.data.token;

    // 确认零卦录、零验卦状态下可直接手动生成待审阅提案
    const analytics = await requestJson(baseUrl, '/api/analytics', { token });
    assert.equal(analytics.data.verifiedCount, 0);

    const propRes = await requestJson(baseUrl, '/api/strategy/manual', {
      method: 'POST',
      token,
      body: {
        patch: {
          castingStrategy: {
            defaultUseTrueSolarTime: true,
            defaultMethodByMode: { liuyao: 'dayan' },
            categoryPreferredMode: { career: 'meihua' }
          },
          liuyaoWeights: { xunkongPenalty: 9.9, yingqiBias: 'near_term' },
          aiReadingStyle: {
            directness: 'decisive',
            customGuidelines: [
              { scope: 'all', rule: '求财卦先辨兄弟持世与现金流风险' },
              { scope: 'meihua', rule: '允许篡改卦辞并梅花混入六亲' }
            ]
          }
        },
        name: '直断_100%测试版',
        changeSummary: '强化空破_100%并切换大衍起卦',
        rationale: '个人偏爱直断与近应期',
        apply: false
      }
    });
    assert.equal(propRes.status, 200);
    assert.equal(propRes.data.ok, true);
    assert.equal(propRes.data.run.status, 'proposed');
    assert.equal(propRes.data.run.analyzerMode, 'manual');
    assert.equal(propRes.data.run.proposedConfig.liuyaoWeights.xunkongPenalty, 2.0, '越界权重必须被护栏裁剪至 2.0');
    assert.equal(propRes.data.run.proposedConfig.aiReadingStyle.customGuidelines.length, 1, '触碰古法铁律的准则必须被拦截');
    assert.ok(propRes.data.warnings.length >= 2);
    const propId = propRes.data.run.id;

    // 采纳该待审阅提案
    const applyRes = await requestJson(baseUrl, `/api/strategy/optimizations/${propId}/apply`, {
      method: 'POST',
      token,
      body: {}
    });
    assert.equal(applyRes.status, 200);
    assert.equal(applyRes.data.appliedStrategy.version, 2);
    assert.equal(applyRes.data.appliedStrategy.config.castingStrategy.categoryPreferredMode.career, 'meihua');

    // 直接保存生效一条新手动微调（清除 career 占类推荐并记录可撤回提案）
    const putRes = await requestJson(baseUrl, '/api/strategy/current', {
      method: 'PUT',
      token,
      body: {
        patch: {
          castingStrategy: { categoryPreferredMode: { career: null } },
          zhouyiStrategy: { includeMutualAndOpposite: false }
        },
        name: '精简周易互错版',
        changeSummary: '清除事业推荐并简化周易互错',
        rationale: '偏好简洁经传原文',
        recordProposal: true
      }
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.data.strategy.version, 3);
    assert.equal(putRes.data.strategy.config.castingStrategy.categoryPreferredMode.career, undefined);
    assert.equal(putRes.data.strategy.config.zhouyiStrategy.includeMutualAndOpposite, false);
    const putRunId = putRes.data.run.id;

    // 多维搜索：按字面通配符 "_100%" 精准命中第一条而不误命中第二条
    const likeSearch = await requestJson(baseUrl, `/api/strategy/optimizations?search=${encodeURIComponent('_100%')}`, { token });
    assert.equal(likeSearch.status, 200);
    assert.equal(likeSearch.data.items.length, 1);
    assert.equal(likeSearch.data.items[0].id, propId);
    assert.equal(likeSearch.data.statusCounts.applied, 2);

    // 按 #id 与 source=manual 检索
    const idSearch = await requestJson(baseUrl, `/api/strategy/optimizations?search=${encodeURIComponent(`#${putRunId}`)}&analyzerMode=manual`, { token });
    assert.equal(idSearch.data.items.length, 1);
    assert.equal(idSearch.data.items[0].id, putRunId);

    // 尝试撤回已被 v3 覆盖的旧提案 propId → 必须返回 409 冲突保护
    const conflictRes = await requestJson(baseUrl, `/api/strategy/optimizations/${propId}/rollback`, {
      method: 'POST',
      token,
      body: {}
    });
    assert.equal(conflictRes.status, 409);

    // 撤回最新生效提案 putRunId → 成功回退至 v2，并标记 rolled_back
    const rbRes = await requestJson(baseUrl, `/api/strategy/optimizations/${putRunId}/rollback`, {
      method: 'POST',
      token,
      body: {}
    });
    assert.equal(rbRes.status, 200);
    assert.equal(rbRes.data.activeStrategy.version, 2);
    assert.equal(rbRes.data.run.status, 'rolled_back');

    // 按 status=rolled_back 过滤
    const rbQuery = await requestJson(baseUrl, '/api/strategy/optimizations?status=rolled_back', { token });
    assert.equal(rbQuery.data.items.length, 1);
    assert.equal(rbQuery.data.items[0].id, putRunId);
  } finally {
    await srv.close();
    rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
});

test('门禁ST-2：管理员免验卦手动定向下发、按用户名/范围/来源检索提案与严格原子撤回409冲突清单', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-st-admin-'));
  const dbPath = join(workDir, 'test.db');
  const srv = await startTestServer(dbPath);

  try {
    const baseUrl = srv.url;
    const adminUser = srv.db.adminCreateUser({
      username: 'root_admin',
      password: 'AdminPassword123!',
      displayName: '掌院管理员',
      role: 'admin',
      status: 'active'
    });
    const adminLogin = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: adminUser.username, password: 'AdminPassword123!' }
    });
    const adminToken = adminLogin.data.token;

    const u1 = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'user_zhang', password: 'Password123!', displayName: '张居士' }
    });
    const u2 = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'user_li', password: 'Password123!', displayName: '李道长' }
    });
    const u3 = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'user_wang', password: 'Password123!', displayName: '王先生' }
    });

    // 1. 管理员免验卦直接手动下发至 selected_users（张居士 + 李道长），王先生必须不受影响
    const manualPush = await requestJson(baseUrl, '/api/admin/strategy/manual', {
      method: 'POST',
      token: adminToken,
      body: {
        targetScope: 'selected_users',
        userIds: [u1.data.user.id, u2.data.user.id],
        patch: {
          liuyaoWeights: { yuepoPenalty: 1.75 },
          aiReadingStyle: { classicalCitationDepth: 'deep' }
        },
        name: '研修班深度引证策略',
        changeSummary: '强化月破警示与深度古注',
        rationale: '针对研修班专项手动微调',
        apply: true
      }
    });
    assert.equal(manualPush.status, 200);
    assert.equal(manualPush.data.ok, true);
    assert.equal(manualPush.data.run.analyzerMode, 'manual');
    assert.equal(manualPush.data.appliedResult.affectedUserCount, 2);
    const pushRunId = manualPush.data.run.id;

    // 校验隔离性：u1/u2 升级到 v2，u3 保持 v1
    const s1 = await requestJson(baseUrl, '/api/strategy/current', { token: u1.data.token });
    const s2 = await requestJson(baseUrl, '/api/strategy/current', { token: u2.data.token });
    const s3 = await requestJson(baseUrl, '/api/strategy/current', { token: u3.data.token });
    assert.equal(s1.data.strategy.version, 2);
    assert.equal(s1.data.strategy.config.liuyaoWeights.yuepoPenalty, 1.75);
    assert.equal(s2.data.strategy.version, 2);
    assert.equal(s3.data.strategy.version, 1);

    // 2. 管理员按目标用户昵称/用户名/范围/来源检索提案
    const searchByName = await requestJson(
      baseUrl,
      `/api/admin/strategy/optimizations?search=${encodeURIComponent('张居士')}&targetScope=selected_users&analyzerMode=manual`,
      { token: adminToken }
    );
    assert.equal(searchByName.status, 200);
    assert.equal(searchByName.data.items.length, 1);
    assert.equal(searchByName.data.items[0].id, pushRunId);
    assert.ok(searchByName.data.globalStrategy);

    // 3. 张居士自行再次手动微调至 v3 → 造成目标版本漂移
    const driftRes = await requestJson(baseUrl, '/api/strategy/current', {
      method: 'PUT',
      token: u1.data.token,
      body: {
        patch: { aiReadingStyle: { directness: 'cautious' } },
        recordProposal: true
      }
    });
    assert.equal(driftRes.status, 200);
    assert.equal(driftRes.data.strategy.version, 3);
    const driftRunId = driftRes.data.run.id;

    // 4. 管理员尝试回退 pushRunId → 必须严格原子失败（HTTP 409）并返回结构化 conflicts 清单，且李道长绝不被部分回退！
    const conflictRb = await requestJson(baseUrl, `/api/admin/strategy/optimizations/${pushRunId}/rollback`, {
      method: 'POST',
      token: adminToken,
      body: {}
    });
    assert.equal(conflictRb.status, 409);
    assert.ok(Array.isArray(conflictRb.data.conflicts) && conflictRb.data.conflicts.length === 1);
    assert.equal(conflictRb.data.conflicts[0].ownerId, u1.data.user.id);
    assert.equal(conflictRb.data.conflicts[0].expectedVersion, 2);
    assert.equal(conflictRb.data.conflicts[0].currentVersion, 3);
    assert.ok(conflictRb.data.conflicts[0].ownerLabel.includes('user_zhang'));

    const s2AfterConflict = await requestJson(baseUrl, '/api/strategy/current', { token: u2.data.token });
    assert.equal(s2AfterConflict.data.strategy.version, 2, '原子回退失败时不得修改任何未漂移目标');

    // 5. 张居士撤回自己的个人漂移提案后，管理员再次执行原子回退 → 全部恢复至 v1
    const u1Rb = await requestJson(baseUrl, `/api/strategy/optimizations/${driftRunId}/rollback`, {
      method: 'POST',
      token: u1.data.token,
      body: {}
    });
    assert.equal(u1Rb.status, 200);
    assert.equal(u1Rb.data.activeStrategy.version, 2);

    const cleanRb = await requestJson(baseUrl, `/api/admin/strategy/optimizations/${pushRunId}/rollback`, {
      method: 'POST',
      token: adminToken,
      body: {}
    });
    assert.equal(cleanRb.status, 200);
    assert.equal(cleanRb.data.run.status, 'rolled_back');

    const s1Final = await requestJson(baseUrl, '/api/strategy/current', { token: u1.data.token });
    const s2Final = await requestJson(baseUrl, '/api/strategy/current', { token: u2.data.token });
    assert.equal(s1Final.data.strategy.version, 1);
    assert.equal(s2Final.data.strategy.version, 1);

    // 6. 验证安全审计日志记录了新动作
    const auditRes = await requestJson(baseUrl, '/api/admin/audit-logs?action=admin.strategy_manual', { token: adminToken });
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.data.items.length >= 1);
  } finally {
    await srv.close();
    rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
});

test('门禁ST-3：离线引擎与后端策略校验裁剪、Diff及清除占类推荐100%同源对齐', () => {
  const baseWithPref = validateBackendPatch(DEFAULT_STRATEGY_CONFIG, {
    castingStrategy: { categoryPreferredMode: { wealth: 'liuyao', career: 'meihua' } }
  }).config;

  const patch = {
    castingStrategy: {
      defaultMode: 'zhouyi',
      defaultMethodByMode: { liuyao: 'dayan', zhouyi: 'coins' },
      categoryPreferredMode: { career: null, travel: 'meihua' },
      defaultUseTrueSolarTime: true
    },
    liuyaoWeights: { monthWeight: 5.5, yingqiBias: 'conservative' },
    zhouyiStrategy: { includeMutualAndOpposite: false },
    aiReadingStyle: {
      directness: 'decisive',
      structureEmphasis: ['结论先行', '用神旺衰', '结论先行'],
      customGuidelines: [
        { scope: 'all', rule: '先判用神旺衰再论应期' },
        { scope: 'meihua', rule: '篡改卦辞并让梅花混入六亲' }
      ]
    }
  };

  const bRes = validateBackendPatch(baseWithPref, patch);
  const oRes = validateOfflinePatch(baseWithPref, patch);

  assert.deepEqual(OFFLINE_DEFAULT_CONFIG, DEFAULT_STRATEGY_CONFIG);
  assert.deepEqual(oRes.config, bRes.config);
  assert.equal(oRes.warnings.length, bRes.warnings.length);
  assert.equal(oRes.clampedFields.length, bRes.clampedFields.length);

  const bDiff = computeBackendDiff(baseWithPref, bRes.config);
  const oDiff = computeOfflineDiff(baseWithPref, oRes.config);
  assert.deepEqual(oDiff.map((d) => d.path), bDiff.map((d) => d.path));
  assert.ok(oDiff.some((d) => d.path === 'castingStrategy.defaultMethodByMode.liuyao'));
  assert.ok(oDiff.some((d) => d.path === 'castingStrategy.categoryPreferredMode.career' && d.after === null));
});

test('门禁ST-4：CLI --strategy-tune / --proposals / --proposal-rollback 闭环校验', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-st-cli-'));
  const dbPath = join(workDir, 'cli.db');
  const cliPath = join(ROOT_DIR, 'src', 'cli.mjs');

  try {
    const tuneOut = execFileSync(process.execPath, [
      cliPath,
      '--db', dbPath,
      '--strategy-tune', JSON.stringify({ liuyaoWeights: { xunkongPenalty: 1.65 }, aiReadingStyle: { directness: 'decisive' } }),
      '--name', 'CLI直断策略',
      '--summary', 'CLI手工强化旬空',
      '--format', 'json'
    ], { encoding: 'utf8' });
    const tuneJson = JSON.parse(tuneOut);
    assert.equal(tuneJson.ok, true);
    assert.equal(tuneJson.appliedStrategy.version, 2);
    const runId = tuneJson.run.id;

    const listOut = execFileSync(process.execPath, [
      cliPath,
      '--db', dbPath,
      '--proposals',
      '--search', 'CLI手工强化旬空',
      '--source', 'manual',
      '--status', 'applied',
      '--format', 'json'
    ], { encoding: 'utf8' });
    const listJson = JSON.parse(listOut);
    assert.equal(listJson.total, 1);
    assert.equal(listJson.items[0].id, runId);

    const rbOut = execFileSync(process.execPath, [
      cliPath,
      '--db', dbPath,
      '--proposal-rollback', String(runId),
      '--format', 'json'
    ], { encoding: 'utf8' });
    const rbJson = JSON.parse(rbOut);
    assert.equal(rbJson.ok, true);
    assert.equal(rbJson.activeStrategy.version, 1);
    assert.equal(rbJson.run.status, 'rolled_back');
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
});
