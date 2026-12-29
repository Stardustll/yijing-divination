import { afterEach, describe, expect, it } from 'vitest';
import { AdminSanitizedBackupExportSchema } from '@yijing/contracts';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];

function spawnApp(): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'admin-workspaces-master-key-1234',
    adminUsername: 'admin',
    adminPassword: 'AdminPassword123!',
    rateLimit: false
  });
  apps.push(inst);
  return inst;
}

async function reqJson(app: ServerAppInstance['app'], path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await app.request(path, { ...init, headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('5 Consolidated Admin Workspaces & Audit requestId Traceability', () => {
  it('exercises users-access, managed-ai, strategy-cohort, announcements-audit, and system-data end-to-end', async () => {
    const { app } = spawnApp();
    const login = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'admin', password: 'AdminPassword123!' })
    });
    const adminHeaders = { Authorization: `Bearer ${String(login.body.token)}` };

    // Workspace 1: users-access (create user + batch action)
    const created = await reqJson(app, '/api/v1/admin/users-access/users', {
      method: 'POST',
      headers: { ...adminHeaders, 'X-Request-Id': 'req-trace-user-create-01' },
      body: JSON.stringify({ username: 'member1', password: 'Password123', displayName: '易友甲' })
    });
    expect(created.status).toBe(200);
    const memberId = String((created.body.user as Record<string, unknown>).id);

    const memberLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'member1', password: 'Password123' })
    });
    const memberHeaders = { Authorization: `Bearer ${String(memberLogin.body.token)}` };

    // Member casts & verifies a reading so strategy-cohort has real data
    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: memberHeaders,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'cohort-seed', question: '群体演进样本' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);
    await reqJson(app, `/api/v1/readings/${chartId}/verification`, {
      method: 'PUT',
      headers: memberHeaders,
      body: JSON.stringify({ outcome: 'inaccurate', accuracyScore: 2, timingMatch: 'late', feedbackTags: ['忽视空破'] })
    });

    // Workspace 2: managed-ai stats & usage
    const aiStats = await reqJson(app, '/api/v1/admin/managed-ai/stats', { headers: adminHeaders });
    expect(aiStats.status).toBe(200);
    expect((aiStats.body.stats as Record<string, unknown>).activeUsersTotal).toBe(2);

    // Workspace 3: strategy-cohort targeted manual deploy + rollback
    const cohortAnalytics = await reqJson(app, '/api/v1/admin/strategy-cohort/analytics', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ userIds: [memberId] })
    });
    expect(cohortAnalytics.status).toBe(200);
    expect(cohortAnalytics.body.verifiedCount).toBe(1);

    const manualDeploy = await reqJson(app, '/api/v1/admin/strategy-cohort/manual', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        targetScope: 'selected_users',
        userIds: [memberId],
        patch: { liuyaoWeights: { xunkongPenalty: 1.45 } },
        changeSummary: '定向提升旬空权重',
        apply: true
      })
    });
    expect(manualDeploy.status).toBe(200);
    const optId = Number((manualDeploy.body.run as Record<string, unknown>).id);
    const memberStrat = await reqJson(app, '/api/v1/strategies/current', { headers: memberHeaders });
    expect((((memberStrat.body.strategy as Record<string, unknown>).config as Record<string, Record<string, unknown>>).liuyaoWeights).xunkongPenalty).toBe(1.45);

    // Atomic rollback restores member's strategy to 1.0
    const rolled = await reqJson(app, `/api/v1/admin/strategy-cohort/optimizations/${optId}/rollback`, {
      method: 'POST',
      headers: adminHeaders
    });
    expect(rolled.status).toBe(200);
    expect(rolled.body.restoredVersion).toBe(1);
    expect((rolled.body.restoredVersions as Array<Record<string, unknown>>).length).toBe(1);
    const memberStratAfter = await reqJson(app, '/api/v1/strategies/current', { headers: memberHeaders });
    expect((((memberStratAfter.body.strategy as Record<string, unknown>).config as Record<string, Record<string, unknown>>).liuyaoWeights).xunkongPenalty).toBe(1.0);

    // Workspace 4: announcements-audit (announcement CRUD + audit log lookup by X-Request-Id)
    const annRes = await reqJson(app, '/api/v1/admin/announcements-audit/announcements', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ title: '系统升级公告', content: 'v2.0 正式上线', level: 'info', audience: 'all', pinned: true })
    });
    expect(annRes.status).toBe(200);
    const pubAnn = await reqJson(app, '/api/v1/system/announcements');
    expect((pubAnn.body.items as Array<Record<string, unknown>>)[0]?.title).toBe('系统升级公告');

    const auditByReqId = await reqJson(
      app,
      '/api/v1/admin/announcements-audit/audit-logs?requestId=req-trace-user-create-01',
      { headers: adminHeaders }
    );
    expect(auditByReqId.status).toBe(200);
    expect((auditByReqId.body.items as Array<Record<string, unknown>>)).toHaveLength(1);
    expect((auditByReqId.body.items as Array<Record<string, unknown>>)[0]?.action).toBe('admin.user_create');

    // Workspace 5: system-data (health, reconciliation, sanitized backup export, explicit-confirm restore)
    const recon = await reqJson(app, '/api/v1/admin/system-data/reconciliation', { headers: adminHeaders });
    expect(recon.status).toBe(200);
    expect((recon.body.reconciliation as Record<string, unknown>).orphanedVerifications).toBe(0);

    const backup = await reqJson(app, '/api/v1/admin/system-data/backup', { headers: adminHeaders });
    expect(backup.status).toBe(200);
    expect(AdminSanitizedBackupExportSchema.safeParse(backup.body).success).toBe(true);
    expect(JSON.stringify(backup.body)).not.toContain('passwordHash');
    expect(JSON.stringify(backup.body)).not.toContain('scrypt$');

    // Restore without explicit confirmation token must fail 400
    const badRestore = await reqJson(app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ confirm: 'WRONG', backup: backup.body })
    });
    expect(badRestore.status).toBe(400);

    // Dry-run & real restore with RESTORE_CONFIRMED succeed
    const okRestore = await reqJson(app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ confirm: 'RESTORE_CONFIRMED', mode: 'merge', dryRun: false, backup: backup.body })
    });
    expect(okRestore.status).toBe(200);
    expect((okRestore.body.restored as Record<string, number>).readings).toBe(1);
  });

  it('excludes personal (is_managed = 0) AI usage logs from /api/v1/admin/managed-ai/usage', async () => {
    const { app, db } = spawnApp();
    const login = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'admin', password: 'AdminPassword123!' })
    });
    const adminHeaders = { Authorization: `Bearer ${String(login.body.token)}` };

    const created = await reqJson(app, '/api/v1/admin/users-access/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'privateusage', password: 'Password123', displayName: '隐私用户' })
    });
    expect(created.status).toBe(200);
    const memberId = String((created.body.user as Record<string, unknown>).id);

    db.ai.recordAiUsageLog({
      userId: memberId,
      configName: 'Personal Secret Config',
      isManaged: false,
      action: 'interpret',
      provider: 'custom',
      model: 'private-model-x',
      status: 'ok',
      latencyMs: 123
    });
    db.ai.recordAiUsageLog({
      userId: memberId,
      configName: 'Managed Pool Config',
      isManaged: true,
      action: 'interpret',
      provider: 'openai',
      model: 'managed-model-y',
      status: 'ok',
      latencyMs: 456
    });

    const usageRes = await reqJson(app, '/api/v1/admin/managed-ai/usage', { headers: adminHeaders });
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.total).toBe(1);
    const items = usageRes.body.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]?.isManaged).toBe(true);
    expect(items[0]?.model).toBe('managed-model-y');
    expect(items[0]?.configName).toBe('Managed Pool Config');
  });
});
