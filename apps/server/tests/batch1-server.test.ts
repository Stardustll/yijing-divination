import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import type { HttpTransport } from '@yijing/ai';
import { AdminLegacyV1ImportRequestSchema, AdminRestoreBackupRequestSchema, AiSseEventSchema } from '@yijing/contracts';
import { createServerApp, type ServerAppInstance } from '../src/app.js';
import { decryptSecret } from '../src/security/vault.js';
import { hashPassword, verifyPassword } from '../src/security/auth-crypto.js';

const apps: ServerAppInstance[] = [];
const DEFAULT_ADMIN_PASSWORD = 'B1AdminPassw0rd!2026';

interface CapturedCall {
  url: string;
  body: string;
  headers?: Record<string, string>;
}

function spawnApp(opts: Parameters<typeof createServerApp>[0] = {}): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'batch1-server-master-key-0123456789',
    adminUsername: 'rootadmin',
    adminPassword: DEFAULT_ADMIN_PASSWORD,
    rateLimit: false,
    ...opts
  });
  apps.push(inst);
  return inst;
}

async function reqJson(
  app: ServerAppInstance['app'],
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; headers: Headers; body: Record<string, unknown> }> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === 'string' && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await app.request(path, { ...init, headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function login(
  app: ServerAppInstance['app'],
  account: string,
  password: string
): Promise<{ headers: Record<string, string>; body: Record<string, unknown> }> {
  const res = await reqJson(app, '/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ account, password })
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return {
    headers: { Authorization: `Bearer ${String(res.body.token)}` },
    body: res.body
  };
}

async function registerUser(
  app: ServerAppInstance['app'],
  username: string,
  password = 'B1UserPassw0rd!2026'
): Promise<{ headers: Record<string, string>; userId: string; token: string }> {
  const res = await reqJson(app, '/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return {
    headers: { Authorization: `Bearer ${String(res.body.token)}` },
    userId: String((res.body.user as Record<string, unknown>).id),
    token: String(res.body.token)
  };
}

function createJsonTransport(
  calls: CapturedCall[],
  options: { reply?: string; delay?: Promise<void> } = {}
): HttpTransport {
  return {
    async request(opts) {
      calls.push({ url: opts.url, body: String(opts.body || ''), headers: opts.headers });
      if (options.delay) await options.delay;
      const body = JSON.stringify({
        model: 'mock',
        choices: [{ message: { content: options.reply || 'BATCH1_MOCK_REPLY' } }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }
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
      const chunks = [
        `data: ${JSON.stringify({ model: 'mock', choices: [{ delta: { content: options.reply || 'BATCH1_MOCK_REPLY' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } })}\n\n`,
        'data: [DONE]\n\n'
      ];
      return {
        status: 200,
        ok: true,
        headers: { 'content-type': 'text/event-stream' },
        text: async () => '',
        async *stream() {
          for (const chunk of chunks) yield chunk;
        }
      };
    }
  };
}


afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Batch 1 server-security: P1-01 env channel metering & guards', () => {
  it('counts env fallback key calls as managed usage, enforces quota, and keeps anonymous blocked', async () => {
    const saved = {
      provider: process.env.YIJING_AI_PROVIDER,
      baseUrl: process.env.YIJING_AI_BASE_URL,
      apiKey: process.env.YIJING_AI_API_KEY,
      model: process.env.YIJING_AI_MODEL
    };
    process.env.YIJING_AI_PROVIDER = 'custom';
    process.env.YIJING_AI_BASE_URL = 'http://127.0.0.1:11434/v1';
    process.env.YIJING_AI_API_KEY = 'sk-env-batch1-test-key-0123456789';
    process.env.YIJING_AI_MODEL = 'env-model';
    try {
      const calls: CapturedCall[] = [];
      const { app, db } = spawnApp({ aiTransport: createJsonTransport(calls) });
      const admin = await login(app, 'rootadmin', DEFAULT_ADMIN_PASSWORD);
      const user = await registerUser(app, 'envuser');
      await reqJson(app, '/api/v1/admin/managed-ai/policy', {
        method: 'PUT',
        headers: admin.headers,
        body: JSON.stringify({ enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 2 })
      });

      const runtime = db.ai.resolveActiveRuntimeConfig(user.userId, 'user');
      expect(runtime?.source).toBe('env');
      expect(runtime?.isManaged).toBe(true);

      const cast = await reqJson(app, '/api/v1/readings', {
        method: 'POST',
        headers: user.headers,
        body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'env-quota-seed', question: '环境变量渠道配额测试' })
      });
      expect(cast.status).toBe(200);
      const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

      for (let i = 0; i < 2; i += 1) {
        const res = await reqJson(app, '/api/v1/ai/interpret', {
          method: 'POST',
          headers: user.headers,
          body: JSON.stringify({ chartId, stream: false })
        });
        expect(res.status).toBe(200);
        expect(res.body.isManaged).toBe(true);
      }
      expect(calls).toHaveLength(2);

      const logs = db.client.sqlite.prepare('SELECT is_managed, status, config_name FROM ai_usage_logs WHERE user_id = ?').all(user.userId) as Array<{
        is_managed: number;
        status: string;
        config_name: string;
      }>;
      expect(logs).toHaveLength(2);
      expect(logs.every((row) => row.is_managed === 1 && row.status === 'ok' && row.config_name.includes('环境变量'))).toBe(true);
      expect(db.ai.getManagedAiQuotaStatus(user.userId, 'user')).toMatchObject({ dailyLimit: 2, usedToday: 2, remaining: 0 });

      const third = await reqJson(app, '/api/v1/ai/interpret', {
        method: 'POST',
        headers: user.headers,
        body: JSON.stringify({ chartId, stream: false })
      });
      expect(third.status).toBe(429);
      expect(third.body.code).toBe('MANAGED_AI_QUOTA_EXCEEDED');
      expect(calls).toHaveLength(2);

      const cloud = spawnApp({
        runtimeMode: 'cloud-server',
        adminPassword: 'CloudAdminPassw0rd!2026',
        aiTransport: createJsonTransport(calls)
      });
      const anon = await reqJson(cloud.app, '/api/v1/ai/interpret', {
        method: 'POST',
        body: JSON.stringify({ chartId, stream: false })
      });
      expect(anon.status).toBe(401);
      expect(anon.body.code).toBe('UNAUTHORIZED');
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        const envKey = key === 'provider'
          ? 'YIJING_AI_PROVIDER'
          : (key === 'baseUrl' ? 'YIJING_AI_BASE_URL' : (key === 'apiKey' ? 'YIJING_AI_API_KEY' : 'YIJING_AI_MODEL'));
        if (value === undefined) delete process.env[envKey];
        else process.env[envKey] = value;
      }
    }
  });
});

describe('Batch 1 server-security: P1-04 async scrypt & profile authLimiter', () => {
  it('derives and verifies passwords asynchronously without blocking timers', async () => {
    let settled = false;
    const pending = hashPassword('AsyncScryptPass!2026').then((hash) => {
      settled = true;
      return hash;
    });
    await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, 0));
    expect(settled).toBe(false);
    const hash = await pending;
    expect(hash.startsWith('scrypt$')).toBe(true);

    const order: string[] = [];
    const verifying = verifyPassword('AsyncScryptPass!2026', hash).then((ok) => {
      order.push('verify');
      return ok;
    });
    await new Promise<void>((resolveTimer) => setTimeout(() => {
      order.push('timer');
      resolveTimer();
    }, 0));
    expect(order[0]).toBe('timer');
    expect(await verifying).toBe(true);
  });

  it('routes PUT /auth/profile through authLimiter instead of apiLimiter', async () => {
    const { app } = spawnApp({
      rateLimit: { authMax: 2, apiMax: 100, windowMs: 60000 }
    });
    const user = await registerUser(app, 'limitprofileuser');
    const firstProfile = await reqJson(app, '/api/v1/auth/profile', {
      method: 'PUT',
      headers: user.headers,
      body: JSON.stringify({ displayName: '第一次改名' })
    });
    expect(firstProfile.status).toBe(200);
    const secondProfile = await reqJson(app, '/api/v1/auth/profile', {
      method: 'PUT',
      headers: user.headers,
      body: JSON.stringify({ displayName: '第二次改名' })
    });
    expect(secondProfile.status).toBe(429);
    expect(secondProfile.body.code).toBe('RATE_LIMITED');
  });

  it('changes password only after verifying current password and prevents no-op double derivation', async () => {
    const { app, db } = spawnApp();
    const oldPass = 'OldPassw0rd!2026';
    const newPass = 'NewPassw0rd!2026';
    const user = await registerUser(app, 'pwdchangeuser', oldPass);

    const samePassword = await reqJson(app, '/api/v1/auth/profile', {
      method: 'PUT',
      headers: user.headers,
      body: JSON.stringify({ currentPassword: oldPass, newPassword: oldPass })
    });
    expect(samePassword.status).toBe(400);
    expect(samePassword.body.code).toBe('PASSWORD_UNCHANGED');

    const wrongCurrent = await reqJson(app, '/api/v1/auth/profile', {
      method: 'PUT',
      headers: user.headers,
      body: JSON.stringify({ currentPassword: 'WrongPassw0rd!2026', newPassword: newPass })
    });
    expect(wrongCurrent.status).toBe(400);
    expect(wrongCurrent.body.code).toBe('INVALID_PASSWORD');

    const changed = await reqJson(app, '/api/v1/auth/profile', {
      method: 'PUT',
      headers: user.headers,
      body: JSON.stringify({ currentPassword: oldPass, newPassword: newPass })
    });
    expect(changed.status).toBe(200);

    const stored = db.auth.getUserById(user.userId, true)!;
    expect(stored.passwordHash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword(newPass, stored.passwordHash)).toBe(true);
    expect(await verifyPassword(oldPass, stored.passwordHash)).toBe(false);

    const oldLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'pwdchangeuser', password: oldPass })
    });
    expect(oldLogin.status).toBe(401);
    await login(app, 'pwdchangeuser', newPass);
  });
});

describe('Batch 1 server-security: P1-06 stream abort usage accounting', () => {
  it('writes an aborted managed usage log in finally and counts it toward daily quota', async () => {
    const streamTransport: HttpTransport = {
      async request() {
        throw new Error('non-stream request is not used');
      },
      async stream(opts) {
        return {
          status: 200,
          ok: true,
          headers: { 'content-type': 'text/event-stream' },
          text: async () => '',
          async *stream() {
            yield 'data: {"choices":[{"delta":{"content":"第一段已发送内容"}}]}\n\n';
            await new Promise<void>((resolveChunk, rejectChunk) => {
              const signal = opts.signal;
              if (signal?.aborted) {
                rejectChunk(new Error('aborted'));
                return;
              }
              const timer = setTimeout(() => resolveChunk(), 3000);
              signal?.addEventListener('abort', () => {
                clearTimeout(timer);
                rejectChunk(new Error('aborted'));
              }, { once: true });
            });
            yield 'data: {"choices":[{"delta":{"content":"第二段"}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n';
            yield 'data: [DONE]\n\n';
          }
        };
      }
    };
    const { app, db } = spawnApp({ aiTransport: streamTransport });
    const admin = await login(app, 'rootadmin', DEFAULT_ADMIN_PASSWORD);
    const managed = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({
        name: 'Stream Managed',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-stream-batch1-0123456789',
        model: 'm1',
        distributionScope: 'all_users',
        enabled: true,
        isActive: true
      })
    });
    expect(managed.status).toBe(200);
    await reqJson(app, '/api/v1/admin/managed-ai/policy', {
      method: 'PUT',
      headers: admin.headers,
      body: JSON.stringify({ enabled: true, allowUserCustomAi: false, dailyLimitPerUser: 1 })
    });
    const user = await registerUser(app, 'abortuser');
    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'abort-seed', question: '流式中止扣额测试' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await new Promise<void>((resolveListen) => server.once('listening', () => resolveListen()));
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/ai/interpret`, {
        method: 'POST',
        headers: { ...user.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ chartId, stream: true }),
        signal: controller.signal
      });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let received = '';
      for (let i = 0; i < 10 && !received.includes('第一段'); i += 1) {
        const chunk = await reader.read();
        if (chunk.done) break;
        received += decoder.decode(chunk.value, { stream: true });
      }
      expect(received).toContain('第一段');
      controller.abort();
      await reader.cancel().catch(() => undefined);

      let abortedLog: Record<string, unknown> | undefined;
      for (let i = 0; i < 60; i += 1) {
        await new Promise<void>((resolveWait) => setTimeout(resolveWait, 25));
        abortedLog = db.client.sqlite.prepare(
          "SELECT * FROM ai_usage_logs WHERE user_id = ? AND action = 'interpret' ORDER BY id DESC LIMIT 1"
        ).get(user.userId) as Record<string, unknown> | undefined;
        if (abortedLog) break;
      }
      expect(abortedLog, 'expected aborted usage log').toBeDefined();
      expect(abortedLog!.status).toBe('aborted');
      expect(Number(abortedLog!.is_managed)).toBe(1);
      expect(Number(abortedLog!.prompt_tokens)).toBeGreaterThan(0);
      expect(Number(abortedLog!.completion_tokens)).toBeGreaterThan(0);
      expect(db.ai.getManagedAiQuotaStatus(user.userId, 'user').usedToday).toBe(1);

      const blocked = await reqJson(app, '/api/v1/ai/interpret', {
        method: 'POST',
        headers: user.headers,
        body: JSON.stringify({ chartId, stream: false })
      });
      expect(blocked.status).toBe(429);
      expect(blocked.body.code).toBe('MANAGED_AI_QUOTA_EXCEEDED');
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});

describe('Batch 1 server-security: P1-07 independent managed concurrency guard', () => {
  it('enforces default maxConcurrentPerUser even when dailyLimitPerUser is 0 and releases slots', async () => {
    const gate = Promise.withResolvers<void>();
    const calls: CapturedCall[] = [];
    const { app, db } = spawnApp({
      aiTransport: createJsonTransport(calls, { delay: gate.promise })
    });
    const admin = await login(app, 'rootadmin', DEFAULT_ADMIN_PASSWORD);
    await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({
        name: 'Concurrent Managed',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-concurrent-batch1-0123456789',
        model: 'm1',
        distributionScope: 'all_users',
        enabled: true,
        isActive: true
      })
    });
    const policyRes = await reqJson(app, '/api/v1/admin/managed-ai/policy', {
      method: 'PUT',
      headers: admin.headers,
      body: JSON.stringify({ enabled: true, allowUserCustomAi: false, dailyLimitPerUser: 0 })
    });
    expect(policyRes.status).toBe(200);
    expect((policyRes.body.policy as Record<string, unknown>).maxConcurrentPerUser).toBe(3);
    expect((policyRes.body.policy as Record<string, unknown>).dailyLimitPerUser).toBe(0);

    const user = await registerUser(app, 'concurrentuser');
    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'concurrent-seed', question: '默认并发上限测试' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

    const payload = JSON.stringify({ chartId, stream: false });
    const inflight = [
      reqJson(app, '/api/v1/ai/interpret', { method: 'POST', headers: user.headers, body: payload }),
      reqJson(app, '/api/v1/ai/interpret', { method: 'POST', headers: user.headers, body: payload }),
      reqJson(app, '/api/v1/ai/interpret', { method: 'POST', headers: user.headers, body: payload })
    ];
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 40));
    const fourth = await reqJson(app, '/api/v1/ai/interpret', { method: 'POST', headers: user.headers, body: payload });
    expect(fourth.status).toBe(429);
    expect(fourth.body.code).toBe('MANAGED_AI_CONCURRENCY_EXCEEDED');
    expect(fourth.headers.get('retry-after')).toBeTruthy();
    expect(db.ai.getManagedAiQuotaStatus(user.userId, 'user').usedToday).toBe(0);

    gate.resolve();
    const results = await Promise.all(inflight);
    for (const result of results) expect(result.status).toBe(200);

    const afterRelease = await reqJson(app, '/api/v1/ai/interpret', { method: 'POST', headers: user.headers, body: payload });
    expect(afterRelease.status).toBe(200);
    expect(calls.length).toBe(4);
  });
});

describe('Batch 1 server-security: P1-09 full sanitized backup restore', () => {
  it('restores users, invitations, access codes, managed pool and readings across instances without orphans', async () => {
    const src = spawnApp({
      adminUsername: 'srcadmin',
      adminPassword: 'SrcAdminPassw0rd!2026',
      masterKey: 'source-instance-master-key-0123456789'
    });
    const target = spawnApp({
      adminUsername: 'targetadmin',
      adminPassword: 'TargetAdminPassw0rd!2026',
      masterKey: 'target-instance-master-key-9876543210'
    });

    const srcAdmin = await login(src.app, 'srcadmin', 'SrcAdminPassw0rd!2026');
    const createdUser = await reqJson(src.app, '/api/v1/admin/users-access/users', {
      method: 'POST',
      headers: srcAdmin.headers,
      body: JSON.stringify({ username: 'restoreduser', password: 'UserPassw0rd!2026', displayName: '恢复用户' })
    });
    expect(createdUser.status).toBe(200);
    const restoredUserId = String((createdUser.body.user as Record<string, unknown>).id);
    const srcUser = await login(src.app, 'restoreduser', 'UserPassw0rd!2026');

    const cast = await reqJson(src.app, '/api/v1/readings', {
      method: 'POST',
      headers: srcUser.headers,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'restore-cross-seed', question: '跨实例恢复样本' })
    });
    expect(cast.status).toBe(200);
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);
    await reqJson(src.app, `/api/v1/readings/${chartId}/verification`, {
      method: 'PUT',
      headers: srcUser.headers,
      body: JSON.stringify({ outcome: 'accurate', accuracyScore: 5, timingMatch: 'exact', feedbackTags: ['应期准确'], actualEvent: '恢复应验' })
    });
    src.db.readings.saveInterpretation(restoredUserId, {
      chartId,
      role: 'assistant',
      content: '恢复的 AI 解读内容'
    });

    const inviteRes = await reqJson(src.app, '/api/v1/admin/users-access/invites', {
      method: 'POST',
      headers: srcAdmin.headers,
      body: JSON.stringify({ count: 1, maxUses: 3, note: 'restore-invite' })
    });
    expect(inviteRes.status).toBe(200);
    const inviteCode = String((inviteRes.body.invite as Record<string, unknown>).code);
    const codeRes = await reqJson(src.app, '/api/v1/admin/users-access/access-codes', {
      method: 'POST',
      headers: srcAdmin.headers,
      body: JSON.stringify({ count: 1, maxUses: 2, sessionHours: 12, note: 'restore-code' })
    });
    expect(codeRes.status).toBe(200);
    const accessCode = String((codeRes.body.accessCode as Record<string, unknown>).code);
    const managedRes = await reqJson(src.app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: srcAdmin.headers,
      body: JSON.stringify({
        name: 'Restore Managed',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-restore-managed-0123456789',
        model: 'm1',
        distributionScope: 'all_users',
        enabled: true,
        isActive: true
      })
    });
    expect(managedRes.status).toBe(200);

    const backupRes = await reqJson(src.app, '/api/v1/admin/system-data/backup', { headers: srcAdmin.headers });
    expect(backupRes.status).toBe(200);
    const backup = backupRes.body;

    const targetAdmin = await login(target.app, 'targetadmin', 'TargetAdminPassw0rd!2026');
    const restore = await reqJson(target.app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: targetAdmin.headers,
      body: JSON.stringify({
        confirm: AdminRestoreBackupRequestSchema.shape.confirm.value,
        mode: 'merge',
        dryRun: false,
        backup
      })
    });
    expect(restore.status, JSON.stringify(restore.body)).toBe(200);
    const restored = restore.body.restored as Record<string, number>;
    expect(restored.users).toBeGreaterThanOrEqual(2);
    expect(restored.invitations).toBe(1);
    expect(restored.accessCodes).toBe(1);
    expect(restored.managedAiConfigs).toBe(1);
    expect(restored.readings).toBe(1);

    const db = target.db.client.sqlite;
    const restoredUserRow = db.prepare("SELECT id, role, password_hash FROM users WHERE username = 'restoreduser'").get() as
      | { id: string; role: string; password_hash: string }
      | undefined;
    expect(restoredUserRow).toBeDefined();
    expect(restoredUserRow!.role).toBe('user');
    expect(restoredUserRow!.password_hash).toBe('!password-reset-required!');

    const orphanCount = db.prepare(`
      SELECT COUNT(*) AS cnt FROM readings r
      LEFT JOIN users u ON u.id = r.owner_id
      WHERE r.owner_id NOT LIKE 'guest_%' AND r.owner_id <> 'local' AND u.id IS NULL
    `).get() as { cnt: number };
    expect(Number(orphanCount.cnt)).toBe(0);

    const managedRow = db.prepare("SELECT api_key, base_url FROM ai_configs WHERE owner_id = '__global_ai__' AND name = 'Restore Managed'").get() as
      | { api_key: string; base_url: string }
      | undefined;
    expect(managedRow).toBeDefined();
    expect(managedRow!.api_key).toBe('');
    expect(managedRow!.base_url).toBe('https://8.8.8.8/v1');
    expect(db.prepare("SELECT 1 FROM invitations WHERE note = 'restore-invite' AND code = ?").get(inviteCode)).toBeDefined();
    expect(db.prepare("SELECT 1 FROM access_codes WHERE note = 'restore-code' AND code = ?").get(accessCode)).toBeDefined();

    // Admin resets restored user's unusable sentinel password, after which restored data is accessible (not orphaned).
    const reset = await reqJson(target.app, `/api/v1/admin/users-access/users/${restoredUserRow!.id}`, {
      method: 'PUT',
      headers: targetAdmin.headers,
      body: JSON.stringify({ resetPassword: 'ResetRestoredPass!2026' })
    });
    expect(reset.status).toBe(200);
    const targetUser = await login(target.app, 'restoreduser', 'ResetRestoredPass!2026');
    const readings = await reqJson(target.app, '/api/v1/readings', { headers: targetUser.headers });
    expect(readings.status).toBe(200);
    expect((readings.body.items as Array<Record<string, unknown>>).some((r) => r.chartId === chartId)).toBe(true);
    const detail = await reqJson(target.app, `/api/v1/readings/${chartId}`, { headers: targetUser.headers });
    expect(detail.status).toBe(200);
    expect((detail.body.reading as Record<string, unknown>).chartId ?? chartId).toBe(chartId);
    const detailJson = JSON.stringify(detail.body);
    expect(detailJson).toContain('恢复应验');
    expect(detailJson).toContain('恢复的 AI 解读内容');

    // Restoring a backup with an owner that cannot be mapped must fail explicitly and roll back.
    const broken = JSON.parse(JSON.stringify(backup)) as { readings: Array<Record<string, unknown>> };
    broken.readings[0]!.ownerId = 'usr_missing_owner_for_restore';
    const brokenRes = await reqJson(target.app, '/api/v1/admin/system-data/restore', {
      method: 'POST',
      headers: targetAdmin.headers,
      body: JSON.stringify({
        confirm: AdminRestoreBackupRequestSchema.shape.confirm.value,
        mode: 'merge',
        dryRun: false,
        backup: broken
      })
    });
    expect(brokenRes.status).toBe(400);
    expect(brokenRes.body.code).toBe('ORPHAN_OWNER');
    const orphanAfter = db.prepare("SELECT COUNT(*) AS cnt FROM readings WHERE owner_id = 'usr_missing_owner_for_restore'").get() as { cnt: number };
    expect(Number(orphanAfter.cnt)).toBe(0);
  });
});

describe('Batch 1 server-security: P1-10 legacy import source key, mapping, and JSON completeness', () => {
  const fixturesDir = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures');
  const fixtureDbPath = join(fixturesDir, 'legacy-v1.4.3.db');
  const fixtureMeta = JSON.parse(readFileSync(join(fixturesDir, 'legacy-v1.4.3.meta.json'), 'utf8')) as {
    legacyUserId: string;
    legacyChartId: string;
    legacyReadingCount: number;
    secretApiKey: string;
    sharedMasterKey: string;
  };
  const confirmToken = AdminLegacyV1ImportRequestSchema.innerType().shape.confirm.value;

  it('accepts optional top-level sourceMasterKey in the legacy import request schema', () => {
    const parsed = AdminLegacyV1ImportRequestSchema.safeParse({
      confirm: confirmToken,
      sourceType: 'sqlite_v1_4_3',
      sourcePath: '/tmp/legacy.db',
      sourceMasterKey: 'source-key-for-schema-test'
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.sourceMasterKey).toBe('source-key-for-schema-test');
    expect(AdminLegacyV1ImportRequestSchema.safeParse({
      confirm: confirmToken,
      sourceType: 'sqlite_v1_4_3',
      sourcePath: '/tmp/legacy.db',
      sourceMasterKey: ''
    }).success).toBe(false);
  });

  it('requires an explicit source master key, re-encrypts into target vault, and rejects wrong keys with explicit 400', async () => {
    const inst = spawnApp({
      adminUsername: 'freshadmin',
      adminPassword: 'FreshAdminPassw0rd!2026',
      masterKey: 'different-target-master-key-0123456789'
    });
    const admin = await login(inst.app, 'freshadmin', 'FreshAdminPassw0rd!2026');
    const sqlite = inst.db.client.sqlite;

    const missingKey = await reqJson(inst.app, '/api/v1/admin/system-data/import-legacy-v1', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({
        confirm: confirmToken,
        sourceType: 'sqlite_v1_4_3',
        sourcePath: fixtureDbPath,
        dryRun: false
      })
    });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.code).toBe('SOURCE_MASTER_KEY_REQUIRED');
    expect(String(missingKey.body.error)).toContain('YIJING_MASTER_KEY');
    const usersAfterFailed = sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE username = 'legacyuser'").get() as { cnt: number };
    expect(Number(usersAfterFailed.cnt)).toBe(0);

    const wrongKey = await reqJson(inst.app, '/api/v1/admin/system-data/import-legacy-v1', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({
        confirm: confirmToken,
        sourceType: 'sqlite_v1_4_3',
        sourcePath: fixtureDbPath,
        payload: { sourceMasterKey: 'wrong-source-master-key' },
        dryRun: false
      })
    });
    expect(wrongKey.status).toBe(400);
    expect(wrongKey.body.code).toBe('SOURCE_MASTER_KEY_INVALID');

    const imported = await reqJson(inst.app, '/api/v1/admin/system-data/import-legacy-v1', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({
        confirm: confirmToken,
        sourceType: 'sqlite_v1_4_3',
        sourcePath: fixtureDbPath,
        sourceMasterKey: fixtureMeta.sharedMasterKey,
        dryRun: false
      })
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    expect(imported.body.readings).toBe(fixtureMeta.legacyReadingCount);
    expect(Number(imported.body.aiConfigs)).toBeGreaterThanOrEqual(1);

    const runtime = inst.db.ai.resolveActiveRuntimeConfig(fixtureMeta.legacyUserId, 'user');
    expect(runtime).not.toBeNull();
    expect(runtime?.apiKey).toBe(fixtureMeta.secretApiKey);
    const aiRow = sqlite.prepare('SELECT api_key FROM ai_configs WHERE owner_id = ?').get(fixtureMeta.legacyUserId) as { api_key: string };
    expect(aiRow.api_key.startsWith('enc:v1:')).toBe(true);
    expect(inst.db.client.decrypt(aiRow.api_key)).toBe(fixtureMeta.secretApiKey);
    expect(() => decryptSecret(aiRow.api_key, fixtureMeta.sharedMasterKey)).toThrow();
  });

  it('maps same-name legacy users onto existing target accounts instead of writing orphan owner rows', async () => {
    const inst = spawnApp({
      adminUsername: 'freshadmin',
      adminPassword: 'FreshAdminPassw0rd!2026',
      masterKey: 'different-target-master-key-0123456789'
    });
    const admin = await login(inst.app, 'freshadmin', 'FreshAdminPassw0rd!2026');
    const existing = await reqJson(inst.app, '/api/v1/admin/users-access/users', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({ username: 'legacyuser', password: 'ExistingLegacyPass!2026' })
    });
    expect(existing.status).toBe(200);
    const existingUserId = String((existing.body.user as Record<string, unknown>).id);
    expect(existingUserId).not.toBe(fixtureMeta.legacyUserId);

    const imported = await reqJson(inst.app, '/api/v1/admin/system-data/import-legacy-v1', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({
        confirm: confirmToken,
        sourceType: 'sqlite_v1_4_3',
        sourcePath: fixtureDbPath,
        payload: { sourceMasterKey: fixtureMeta.sharedMasterKey },
        dryRun: false
      })
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    const sqlite = inst.db.client.sqlite;
    const mappedReadings = sqlite.prepare('SELECT COUNT(*) AS cnt FROM readings WHERE owner_id = ?').get(existingUserId) as { cnt: number };
    expect(Number(mappedReadings.cnt)).toBe(fixtureMeta.legacyReadingCount);
    const orphanReadings = sqlite.prepare('SELECT COUNT(*) AS cnt FROM readings WHERE owner_id = ?').get(fixtureMeta.legacyUserId) as { cnt: number };
    expect(Number(orphanReadings.cnt)).toBe(0);
    const mappedConfig = sqlite.prepare('SELECT api_key FROM ai_configs WHERE owner_id = ?').get(existingUserId) as { api_key: string } | undefined;
    expect(mappedConfig).toBeDefined();
    expect(inst.db.client.decrypt(mappedConfig!.api_key)).toBe(fixtureMeta.secretApiKey);
    const runtime = inst.db.ai.resolveActiveRuntimeConfig(existingUserId, 'user');
    expect(runtime?.apiKey).toBe(fixtureMeta.secretApiKey);
  });

  it('imports JSON strategies, verifications, interpretations and strategy links under targetOwnerId', async () => {
    const inst = spawnApp({
      adminUsername: 'freshadmin',
      adminPassword: 'FreshAdminPassw0rd!2026'
    });
    const admin = await login(inst.app, 'freshadmin', 'FreshAdminPassw0rd!2026');
    const targetUserRes = await reqJson(inst.app, '/api/v1/admin/users-access/users', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({ username: 'jsonowner', password: 'JsonOwnerPass!2026' })
    });
    expect(targetUserRes.status).toBe(200);
    const targetOwnerId = String((targetUserRes.body.user as Record<string, unknown>).id);

    const payload = {
      readings: [
        {
          chartId: 'JSON-CHART-1',
          ownerId: 'usr_attacker_claimed_owner',
          mode: 'liuyao',
          method: 'coins',
          question: 'JSON 导入测试',
          chart: { chartId: 'JSON-CHART-1' },
          strategyVersionId: 99
        }
      ],
      strategies: [
        {
          id: 99,
          version: 2,
          name: 'JSON 导入策略',
          config: { liuyaoWeights: { xunkongPenalty: 1.2 } },
          changeSummary: 'JSON import',
          rationale: 'test'
        }
      ],
      verifications: [
        {
          chartId: 'JSON-CHART-1',
          outcome: 'accurate',
          accuracyScore: 5,
          timingMatch: 'exact',
          actualEvent: 'JSON 应验',
          feedbackTags: ['应期准确']
        }
      ],
      interpretations: [
        {
          chartId: 'JSON-CHART-1',
          role: 'assistant',
          content: 'JSON 解读内容',
          providerName: 'mock',
          model: 'm1',
          strategyVersionId: 99,
          createdAt: '2026-01-02T03:04:05.000Z'
        }
      ]
    };
    const dry = await reqJson(inst.app, '/api/v1/admin/system-data/import-legacy-v1', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({ confirm: confirmToken, sourceType: 'account_json_v1', payload, dryRun: true })
    });
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({ readings: 1, verifications: 1, interpretations: 1, strategies: 1 });

    const imported = await reqJson(inst.app, '/api/v1/admin/system-data/import-legacy-v1', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({
        confirm: confirmToken,
        sourceType: 'account_json_v1',
        payload,
        targetOwnerId,
        dryRun: false
      })
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    expect(imported.body).toMatchObject({ readings: 1, verifications: 1, interpretations: 1, strategies: 1 });

    const sqlite = inst.db.client.sqlite;
    const reading = sqlite.prepare('SELECT owner_id, strategy_version_id FROM readings WHERE chart_id = ?').get('JSON-CHART-1') as
      | { owner_id: string; strategy_version_id: number | null }
      | undefined;
    expect(reading?.owner_id).toBe(targetOwnerId);
    const strategy = sqlite.prepare('SELECT id FROM strategy_profiles WHERE owner_id = ? AND version = 2').get(targetOwnerId) as
      | { id: number }
      | undefined;
    expect(strategy).toBeDefined();
    expect(reading?.strategy_version_id).toBe(strategy!.id);
    const ver = sqlite.prepare('SELECT owner_id, outcome, accuracy_score FROM verifications WHERE owner_id = ? AND chart_id = ?').get(targetOwnerId, 'JSON-CHART-1') as
      | { owner_id: string; outcome: string; accuracy_score: number }
      | undefined;
    expect(ver).toMatchObject({ owner_id: targetOwnerId, outcome: 'accurate', accuracy_score: 5 });
    const interp = sqlite.prepare('SELECT owner_id, content, strategy_version_id FROM ai_interpretations WHERE owner_id = ? AND chart_id = ?').get(targetOwnerId, 'JSON-CHART-1') as
      | { owner_id: string; content: string; strategy_version_id: number | null }
      | undefined;
    expect(interp).toMatchObject({ owner_id: targetOwnerId, content: 'JSON 解读内容', strategy_version_id: strategy!.id });
    const claimedOwnerRows = sqlite.prepare("SELECT COUNT(*) AS cnt FROM readings WHERE owner_id = 'usr_attacker_claimed_owner'").get() as { cnt: number };
    expect(Number(claimedOwnerRows.cnt)).toBe(0);
  });
});

describe('Batch 1 server-security: P1-47 cohort optimization empty samples', () => {
  it('returns structured 400 NO_ELIGIBLE_SAMPLES instead of HTTP 200 run:null', async () => {
    const { app, db } = spawnApp();
    const admin = await login(app, 'rootadmin', DEFAULT_ADMIN_PASSWORD);
    const adminId = String((admin.body.user as Record<string, unknown>).id);
    const res = await reqJson(app, '/api/v1/admin/strategy-cohort/optimize', {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({ userIds: [adminId], preferAi: false, apply: false, targetScope: 'global_default' })
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NO_ELIGIBLE_SAMPLES');
    expect(String(res.body.error || '').length).toBeGreaterThan(0);
    expect(res.body.run).toBeUndefined();
    const runs = db.client.sqlite.prepare("SELECT COUNT(*) AS cnt FROM optimization_runs WHERE scope_type = 'admin_cohort'").get() as { cnt: number };
    expect(Number(runs.cnt)).toBe(0);
  });
});

describe('Batch 1 server-security: interpretation strategyVersion consistency', () => {
  it('returns real strategyVersion (not strategy_profiles.id) on stream done, non-stream, and history', async () => {
    const saved = {
      provider: process.env.YIJING_AI_PROVIDER,
      baseUrl: process.env.YIJING_AI_BASE_URL,
      apiKey: process.env.YIJING_AI_API_KEY,
      model: process.env.YIJING_AI_MODEL
    };
    process.env.YIJING_AI_PROVIDER = 'custom';
    process.env.YIJING_AI_BASE_URL = 'http://127.0.0.1:11434/v1';
    process.env.YIJING_AI_API_KEY = 'sk-env-batch1-test-key-0123456789';
    process.env.YIJING_AI_MODEL = 'env-model';
    try {
      const calls: CapturedCall[] = [];
      const inst = spawnApp({ aiTransport: createJsonTransport(calls) });
      const user = await registerUser(inst.app, 'versionuser');
      const cast = await reqJson(inst.app, '/api/v1/readings', {
        method: 'POST',
        headers: user.headers,
        body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'version-seed', question: '策略版本映射校验' })
      });
      expect(cast.status).toBe(200);
      const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

      const baseline = inst.db.strategies.getActiveStrategy(user.userId);
      inst.db.strategies.createStrategyVersion({
        ownerId: user.userId,
        name: '策略 v2 版本映射校验',
        config: baseline.config,
        changeSummary: '校验 strategyVersion 为真实版本',
        activate: true
      });
      const active = inst.db.strategies.getActiveStrategy(user.userId);
      expect(active.version).toBe(2);
      expect(active.id).not.toBe(active.version);

      const nonStream = await reqJson(inst.app, '/api/v1/ai/followup', {
        method: 'POST',
        headers: user.headers,
        body: JSON.stringify({ chartId, question: '非流式追问', stream: false })
      });
      expect(nonStream.status, JSON.stringify(nonStream.body)).toBe(200);
      const nsUser = nonStream.body.userInterpretationRecord as Record<string, unknown>;
      const nsAssistant = nonStream.body.interpretationRecord as Record<string, unknown>;
      expect(nsUser).toMatchObject({ role: 'user', content: '非流式追问', strategyVersionId: active.id, strategyVersion: active.version });
      expect(nsAssistant).toMatchObject({ role: 'assistant', strategyVersionId: active.id, strategyVersion: active.version });

      const sseRes = await inst.app.request('/api/v1/ai/followup', {
        method: 'POST',
        headers: { ...user.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ chartId, question: '流式追问', stream: true })
      });
      expect(sseRes.status).toBe(200);
      const sseEvents = (await sseRes.text())
        .split('\n\n')
        .map((block) => block.split('\n').find((line) => line.startsWith('data:'))?.slice(5).trim())
        .filter((raw): raw is string => Boolean(raw))
        .map((raw) => JSON.parse(raw) as Record<string, unknown>);
      const doneEvent = sseEvents[sseEvents.length - 1] as Record<string, unknown>;
      expect(doneEvent.type).toBe('done');
      const sseUser = doneEvent.userInterpretationRecord as Record<string, unknown>;
      const sseAssistant = doneEvent.interpretationRecord as Record<string, unknown>;
      expect(sseUser).toMatchObject({ role: 'user', content: '流式追问', strategyVersionId: active.id, strategyVersion: active.version });
      expect(sseAssistant).toMatchObject({ role: 'assistant', strategyVersionId: active.id, strategyVersion: active.version });
      const parsedDone = AiSseEventSchema.parse(doneEvent);
      expect(parsedDone.type === 'done' ? parsedDone.userInterpretationRecord?.clientUid : null).toBe(sseUser.clientUid);
      expect(parsedDone.type === 'done' ? parsedDone.userInterpretationRecord?.strategyVersion : null).toBe(active.version);

      const thread = await reqJson(inst.app, `/api/v1/readings/${chartId}/interpretations`, { headers: user.headers });
      expect(thread.status).toBe(200);
      const items = thread.body.items as Array<Record<string, unknown>>;
      expect(items).toHaveLength(4);
      expect(items.map((item) => item.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(items.every((item) => item.strategyVersionId === active.id && item.strategyVersion === active.version)).toBe(true);
      expect(items.map((item) => item.clientUid)).toEqual([nsUser.clientUid, nsAssistant.clientUid, sseUser.clientUid, sseAssistant.clientUid]);
    } finally {
      const envMap: Record<string, string | undefined> = {
        provider: saved.provider,
        baseUrl: saved.baseUrl,
        apiKey: saved.apiKey,
        model: saved.model
      };
      for (const [key, value] of Object.entries(envMap)) {
        const envKey = key === 'provider'
          ? 'YIJING_AI_PROVIDER'
          : (key === 'baseUrl' ? 'YIJING_AI_BASE_URL' : (key === 'apiKey' ? 'YIJING_AI_API_KEY' : 'YIJING_AI_MODEL'));
        if (value === undefined) delete process.env[envKey];
        else process.env[envKey] = value;
      }
    }
  });
});

