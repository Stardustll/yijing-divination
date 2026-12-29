import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpTransport } from '@yijing/ai';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];

function spawnApp(opts: Parameters<typeof createServerApp>[0] = {}): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'phase3-hardening-master-key-012345',
    adminUsername: 'admin',
    adminPassword: 'AdminPassword123!',
    rateLimit: false,
    ...opts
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

async function loginAdmin(app: ServerAppInstance['app']) {
  const login = await reqJson(app, '/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ account: 'admin', password: 'AdminPassword123!' })
  });
  return { Authorization: `Bearer ${String(login.body.token)}` };
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Phase 3 & 5 server hardening regressions', () => {
  it('enforces managed AI quota on POST /api/v1/ai/test and records action=test usage logs', async () => {
    const transport: HttpTransport = {
      async request() {
        const body = JSON.stringify({
          model: 'mock-test',
          choices: [{ message: { content: 'PONG' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        });
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'application/json' },
          text: async () => body,
          json: async <T = unknown>() => JSON.parse(body) as T
        };
      },
      async stream() {
        throw new Error('unused');
      }
    };
    const { app, db } = spawnApp({ aiTransport: transport });
    const adminHeaders = await loginAdmin(app);

    const userRes = await reqJson(app, '/api/v1/admin/users-access/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'probeuser', password: 'Password123', displayName: '测连用户' })
    });
    const userId = String((userRes.body.user as Record<string, unknown>).id);
    const userLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'probeuser', password: 'Password123' })
    });
    const userHeaders = { Authorization: `Bearer ${String(userLogin.body.token)}` };

    const managedRes = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Quota Managed Probe',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-managed-probe-123456789',
        model: 'mock-test',
        distributionScope: 'all_users',
        enabled: true,
        isActive: true
      })
    });
    const managedId = Number((managedRes.body.config as Record<string, unknown>).id);

    await reqJson(app, '/api/v1/admin/managed-ai/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: true, allowUserCustomAi: false, dailyLimitPerUser: 1 })
    });

    const first = await reqJson(app, '/api/v1/ai/test', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ id: managedId })
    });
    expect(first.status).toBe(200);
    expect(first.body.ok).toBe(true);

    const logs = db.client.sqlite
      .prepare('SELECT action, is_managed, status FROM ai_usage_logs WHERE user_id = ?')
      .all(userId) as Array<{ action: string; is_managed: number; status: string }>;
    expect(logs).toEqual([{ action: 'test', is_managed: 1, status: 'ok' }]);

    const blocked = await reqJson(app, '/api/v1/ai/test', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ id: managedId })
    });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('MANAGED_AI_QUOTA_EXCEEDED');
  });

  it('returns HTTP 503 from GET /api/v1/system/health when database is degraded', async () => {
    const inst = spawnApp();
    const prepareSpy = vi.spyOn(inst.db.client.sqlite, 'prepare').mockImplementation(() => {
      throw new Error('database is not open');
    });
    try {
      const res = await reqJson(inst.app, '/api/v1/system/health');
      expect(res.status).toBe(503);
      expect(res.body.ok).toBe(false);
      expect(res.body.status).toBe('degraded');
    } finally {
      prepareSpy.mockRestore();
    }
  });

  it('writes cleared_readings receipts on adminBatchDeleteReadings for Sync v3 non-resurrection', async () => {
    const { app, db } = spawnApp();
    const adminHeaders = await loginAdmin(app);
    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'admin-del-sync', question: '后台删除同步' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);
    const adminId = String((db.client.sqlite.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id);

    const del = await reqJson(app, '/api/v1/admin/system-data/readings/batch-delete', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ items: [{ chartId, ownerId: adminId }] })
    });
    expect(del.status).toBe(200);
    expect(del.body.deletedCount).toBe(1);

    const cleared = db.client.sqlite
      .prepare('SELECT chart_id, sync_seq FROM cleared_readings WHERE owner_id = ? AND chart_id = ?')
      .get(adminId, chartId) as { chart_id: string; sync_seq: number } | undefined;
    expect(cleared).toBeDefined();
    expect(cleared!.sync_seq).toBeGreaterThan(0);
  });

  it('rejects backup restore without an active admin and normalizes multiple active strategies', async () => {
    const { app, db } = spawnApp();
    const adminHeaders = await loginAdmin(app);
    const backup = await reqJson(app, '/api/v1/admin/system-data/backup', { headers: adminHeaders });
    const badBackup = structuredClone(backup.body) as { users: Array<Record<string, unknown>> };
    for (const u of badBackup.users) u.role = 'user';

    const denied = await reqJson(app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ confirm: 'RESTORE_CONFIRMED', mode: 'merge', dryRun: false, backup: badBackup })
    });
    expect(denied.status).toBe(400);
    expect(denied.body.code).toBe('LAST_ADMIN_REQUIRED');

    const adminId = String((db.client.sqlite.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id);
    const activeStrat = db.strategies.getActiveStrategy(adminId);
    const multiActiveBackup = structuredClone(backup.body) as { strategies: Array<Record<string, unknown>> };
    multiActiveBackup.strategies = [
      { ...activeStrat, id: 1, ownerId: adminId, version: 1, isActive: true },
      { ...activeStrat, id: 2, ownerId: adminId, version: 2, name: 'v2 active', isActive: true }
    ];

    const restored = await reqJson(app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ confirm: 'RESTORE_CONFIRMED', mode: 'merge', dryRun: false, backup: multiActiveBackup })
    });
    expect(restored.status).toBe(200);
    const activeRows = db.client.sqlite
      .prepare('SELECT version FROM strategy_profiles WHERE owner_id = ? AND is_active = 1')
      .all(adminId) as Array<{ version: number }>;
    expect(activeRows).toEqual([{ version: 2 }]);
  });

  it('sanitizes unhandled 500 error responses without leaking internal details', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { app, db } = spawnApp();
      const orig = db.auth.getAuthPolicy;
      db.auth.getAuthPolicy = () => {
        throw new Error('SQLITE_ERROR: secret table /var/private/db.sqlite');
      };
      const res = await reqJson(app, '/api/v1/system/info');
      db.auth.getAuthPolicy = orig;
      expect(res.status).toBe(500);
      expect(res.body.error).toBe('服务器内部错误');
      expect(JSON.stringify(res.body)).not.toContain('SQLITE_ERROR');
      expect(JSON.stringify(res.body)).not.toContain('/var/private');
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('uses rightmost X-Forwarded-For under trustProxy and rejects HTTP downgrade CORS origins on HTTPS', async () => {
    const { app, db } = spawnApp({ trustProxy: true });
    const adminHeaders = await loginAdmin(app);
    await reqJson(app, '/api/v1/admin/announcements-audit/announcements', {
      method: 'POST',
      headers: { ...adminHeaders, 'X-Forwarded-For': '127.0.0.1, 203.0.113.99' },
      body: JSON.stringify({ title: 'XFF Check', content: 'test', level: 'info', audience: 'all' })
    });
    const audit = db.client.sqlite
      .prepare("SELECT ip FROM audit_logs WHERE action = 'admin.announcement_create' ORDER BY id DESC LIMIT 1")
      .get() as { ip: string };
    expect(audit.ip).toBe('203.0.113.99');

    const downgrade = await app.request('https://yijing.example.com/api/v1/system/info', {
      headers: {
        Host: 'yijing.example.com',
        Origin: 'http://yijing.example.com'
      }
    });
    expect(downgrade.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('returns per-code access-code usages fairly even when another code exceeds 500 usages', async () => {
    const { app, db } = spawnApp();
    const adminHeaders = await loginAdmin(app);
    const created = await reqJson(app, '/api/v1/admin/users-access/access-codes', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ count: 2, maxUses: 100, sessionHours: 1, note: 'fairness' })
    });
    const items = created.body.items as Array<{ id: string; code: string }>;
    const codeA = items[0]!;
    const codeB = items[1]!;
    const insUsage = db.client.sqlite.prepare(
      'INSERT INTO access_code_usages (access_code_id, code, ip, user_agent, used_at) VALUES (?, ?, ?, ?, ?)'
    );
    const now = new Date().toISOString();
    for (let i = 0; i < 60; i += 1) insUsage.run(codeA.id, codeA.code, '198.51.100.1', 'bot', now);
    for (let i = 0; i < 5; i += 1) insUsage.run(codeB.id, codeB.code, '198.51.100.2', 'bot', now);

    const listed = db.auth.listAccessCodesAdmin().items;
    const foundA = listed.find((item) => item.id === codeA.id);
    const foundB = listed.find((item) => item.id === codeB.id);
    expect(foundA?.usages).toHaveLength(50);
    expect(foundB?.usages).toHaveLength(5);
  });
});
