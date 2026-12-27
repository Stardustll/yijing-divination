import { afterEach, describe, expect, it } from 'vitest';
import type { HttpTransport } from '@yijing/ai';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const ADMIN_PASSWORD = 'CloudAdminPass!2026';
const apps: ServerAppInstance[] = [];

function spawnCloudApp(transport: HttpTransport): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'test-routes-ssrf-master-key-0123456789',
    runtimeMode: 'cloud-server',
    adminUsername: 'rootadmin',
    adminPassword: ADMIN_PASSWORD,
    rateLimit: false,
    aiTransport: transport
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
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await app.request(path, { ...init, headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

function createMockTransport(): { transport: HttpTransport; calls: Array<{ url: string; method: string }> } {
  const calls: Array<{ url: string; method: string }> = [];
  const payload = JSON.stringify({
    id: 'mock-completion',
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: '模拟回复内容' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
    data: [{ id: 'mock-model', object: 'model' }]
  });
  const transport: HttpTransport = {
    async request(req) {
      calls.push({ url: req.url, method: req.method || 'GET' });
      return {
        status: 200,
        ok: true,
        headers: { 'content-type': 'application/json' },
        text: async () => payload,
        json: async <T = unknown>() => JSON.parse(payload) as T
      };
    },
    async stream() {
      throw new Error('stream transport is not used in these tests');
    }
  };
  return { transport, calls };
}

async function loginAdmin(app: ServerAppInstance['app']): Promise<Record<string, string>> {
  const res = await reqJson(app, '/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ account: 'rootadmin', password: ADMIN_PASSWORD })
  });
  expect(res.status).toBe(200);
  return { Authorization: `Bearer ${String(res.body.token)}` };
}

async function registerUser(app: ServerAppInstance['app'], username: string): Promise<Record<string, string>> {
  const res = await reqJson(app, '/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'Password123' })
  });
  expect(res.status).toBe(200);
  return { Authorization: `Bearer ${String(res.body.token)}` };
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Route-level SSRF enforcement for managed AI endpoints', () => {
  it('rejects admin metadata probes/save/update, keeps admin private policy, and allows public endpoints', async () => {
    const { transport, calls } = createMockTransport();
    const { app } = spawnCloudApp(transport);
    const adminHeaders = await loginAdmin(app);

    const metadataBody = {
      provider: 'custom',
      baseUrl: 'https://[64:ff9b::a9fe:a9fe]/latest',
      apiKey: 'sk-route-test-meta',
      model: 'meta-model'
    };

    // Draft probe and model discovery must reject mapped metadata IP even for admins.
    const metaProbe = await reqJson(app, '/api/v1/admin/managed-ai/test', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify(metadataBody)
    });
    expect(metaProbe.status).toBe(400);
    expect(String(metaProbe.body.error)).toContain('云元数据');

    const metaModels = await reqJson(app, '/api/v1/admin/managed-ai/models', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify(metadataBody)
    });
    expect(metaModels.status).toBe(400);
    expect(String(metaModels.body.error)).toContain('云元数据');
    expect(calls).toHaveLength(0);

    // Saving a managed config pointing to metadata must be blocked.
    const metaSave = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'MetaManaged', ...metadataBody, enabled: true, isActive: true })
    });
    expect(metaSave.status).toBe(400);
    expect(String(metaSave.body.error)).toContain('云元数据');

    // Admin allowPrivate policy is preserved: private addresses can still be configured.
    const privateSave = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'PrivateManaged',
        provider: 'custom',
        baseUrl: 'https://[::ffff:c0a8:101]/v1',
        apiKey: 'sk-route-test-private',
        model: 'private-model',
        enabled: true,
        isActive: true
      })
    });
    expect(privateSave.status).toBe(200);
    const privateId = Number((privateSave.body.config as Record<string, unknown>).id);
    expect(privateId).toBeGreaterThan(0);

    // Updating that config to metadata must also be rejected.
    const metaUpdate = await reqJson(app, `/api/v1/admin/managed-ai/configs/${privateId}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'PrivateManaged', ...metadataBody, enabled: true, isActive: true })
    });
    expect(metaUpdate.status).toBe(400);
    expect(String(metaUpdate.body.error)).toContain('云元数据');

    // Public managed config saves/probes/models normally.
    const publicSave = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'PublicManaged',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-route-test-public',
        model: 'public-model',
        enabled: true,
        isActive: true
      })
    });
    expect(publicSave.status).toBe(200);
    const publicId = Number((publicSave.body.config as Record<string, unknown>).id);

    const publicProbe = await reqJson(app, `/api/v1/admin/managed-ai/configs/${publicId}/test`, {
      method: 'POST',
      headers: adminHeaders
    });
    expect(publicProbe.status).toBe(200);
    expect(publicProbe.body.ok).toBe(true);

    const draftProbe = await reqJson(app, '/api/v1/admin/managed-ai/test', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-route-test-public',
        model: 'public-model'
      })
    });
    expect(draftProbe.status).toBe(200);
    expect(draftProbe.body.ok).toBe(true);

    const publicModels = await reqJson(app, '/api/v1/admin/managed-ai/models', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-route-test-public',
        model: 'public-model'
      })
    });
    expect(publicModels.status).toBe(200);
    expect(publicModels.body.ok).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.url.startsWith('https://8.8.8.8/v1'))).toBe(true);
  });

  it('rejects stored metadata URLs on /managed-ai/configs/{id}/test, /managed-ai/test and /managed-ai/models', async () => {
    const { transport, calls } = createMockTransport();
    const inst = spawnCloudApp(transport);
    const adminHeaders = await loginAdmin(inst.app);

    // Simulate a pre-existing stored managed channel with a metadata URL.
    const stored = inst.db.ai.upsertGlobalAiConfig({
      name: 'StoredMeta',
      provider: 'custom',
      baseUrl: 'https://[64:ff9b::a9fe:a9fe]/latest',
      apiKey: 'sk-route-test-stored-meta',
      model: 'meta-model',
      enabled: true,
      isActive: true
    });

    const testStored = await reqJson(inst.app, `/api/v1/admin/managed-ai/configs/${stored.id}/test`, {
      method: 'POST',
      headers: adminHeaders
    });
    expect(testStored.status).toBe(400);
    expect(String(testStored.body.error)).toContain('云元数据');

    const probeStored = await reqJson(inst.app, '/api/v1/admin/managed-ai/test', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ id: stored.id })
    });
    expect(probeStored.status).toBe(400);
    expect(String(probeStored.body.error)).toContain('云元数据');

    const modelsStored = await reqJson(inst.app, '/api/v1/admin/managed-ai/models', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ id: stored.id })
    });
    expect(modelsStored.status).toBe(400);
    expect(String(modelsStored.body.error)).toContain('云元数据');
    expect(calls).toHaveLength(0);
  });

  it('allows normal users to invoke admin-configured private managed channels while still blocking managed metadata and personal private URLs', async () => {
    const { transport, calls } = createMockTransport();
    const inst = spawnCloudApp(transport);
    const { app } = inst;
    const adminHeaders = await loginAdmin(app);
    const userHeaders = await registerUser(app, 'managedprivateuser');

    await reqJson(app, '/api/v1/admin/managed-ai/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 100 })
    });

    // Personal private AI URLs remain strictly blocked for normal users in cloud-server mode.
    const personalPrivateSave = await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({
        name: 'PersonalPrivate',
        provider: 'custom',
        baseUrl: 'https://[::ffff:c0a8:101]/v1',
        apiKey: 'sk-personal-private',
        model: 'private-model'
      })
    });
    expect(personalPrivateSave.status).toBe(400);
    expect(String(personalPrivateSave.body.error)).toContain('公网云端模式禁止');

    const personalPrivateProbe = await reqJson(app, '/api/v1/ai/test', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({
        provider: 'custom',
        baseUrl: 'https://[::ffff:c0a8:101]/v1',
        apiKey: 'sk-personal-private',
        model: 'private-model'
      })
    });
    expect(personalPrivateProbe.status).toBe(400);
    expect(String(personalPrivateProbe.body.error)).toContain('公网云端模式禁止');
    expect(calls).toHaveLength(0);

    // Admin-configured managed channel may target an intranet/loopback gateway (e.g. internal Ollama).
    const privateSave = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'PrivateManaged',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: 'sk-route-test-private',
        model: 'private-model',
        enabled: true,
        isActive: true
      })
    });
    expect(privateSave.status).toBe(200);
    const privateId = Number((privateSave.body.config as Record<string, unknown>).id);
    expect(privateId).toBeGreaterThan(0);

    const userProbeActive = await reqJson(app, '/api/v1/ai/test', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({})
    });
    expect(userProbeActive.status).toBe(200);
    expect(userProbeActive.body.ok).toBe(true);
    expect(calls.some((call) => call.url.startsWith('http://127.0.0.1:11434/v1'))).toBe(true);

    const callsBeforeProbeById = calls.length;
    const userProbeById = await reqJson(app, '/api/v1/ai/test', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ id: privateId })
    });
    expect(userProbeById.status).toBe(200);
    expect(userProbeById.body.ok).toBe(true);
    expect(calls.length).toBeGreaterThan(callsBeforeProbeById);

    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'managed-private-allowed-seed', question: '托管私网通道可信测试' })
    });
    expect(cast.status).toBe(200);
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

    const callsBeforeInterpret = calls.length;
    const interpretPrivate = await reqJson(app, '/api/v1/ai/interpret', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ chartId, stream: false })
    });
    expect(interpretPrivate.status).toBe(200);
    expect(calls.length).toBeGreaterThan(callsBeforeInterpret);

    await reqJson(app, `/api/v1/readings/${chartId}/verification`, {
      method: 'PUT',
      headers: userHeaders,
      body: JSON.stringify({
        outcome: 'inaccurate',
        accuracyScore: 2,
        timingMatch: 'late',
        feedbackTags: ['应期偏晚'],
        actualEvent: '托管私网放行测试'
      })
    });
    const callsBeforeOptimize = calls.length;
    const optimizePrivate = await reqJson(app, '/api/v1/strategies/optimize', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ preferAi: true, apply: false })
    });
    expect(optimizePrivate.status).toBe(200);
    expect(calls.length).toBeGreaterThan(callsBeforeOptimize);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.url.startsWith('http://127.0.0.1:11434/v1'))).toBe(true);

    // Managed metadata endpoints (including embedded IPv4 forms) are always rejected.
    const callsBeforeMetadata = calls.length;
    for (const [index, metaUrl] of [
      'https://[::ffff:a9fe:a9fe]/latest',
      'https://[64:ff9b::a9fe:a9fe]/latest'
    ].entries()) {
      inst.db.ai.upsertGlobalAiConfig({
        name: `ManagedMeta${index}`,
        provider: 'custom',
        baseUrl: metaUrl,
        apiKey: 'sk-managed-meta',
        model: 'meta-model',
        enabled: true,
        isActive: true
      });
      const metaProbe = await reqJson(app, '/api/v1/ai/test', {
        method: 'POST',
        headers: userHeaders,
        body: JSON.stringify({})
      });
      expect(metaProbe.status).toBe(400);
      expect(String(metaProbe.body.error)).toContain('云元数据');
    }

    // Re-activate the embedded NAT64 metadata channel to verify interpret + strategies too.
    inst.db.ai.upsertGlobalAiConfig({
      name: 'ManagedMetaOptimize',
      provider: 'custom',
      baseUrl: 'https://[64:ff9b::a9fe:a9fe]/latest',
      apiKey: 'sk-managed-meta',
      model: 'meta-model',
      enabled: true,
      isActive: true
    });
    const metaInterpret = await reqJson(app, '/api/v1/ai/interpret', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ chartId, stream: false })
    });
    expect(metaInterpret.status).toBe(400);
    expect(String(metaInterpret.body.error)).toContain('云元数据');

    const metaOptimize = await reqJson(app, '/api/v1/strategies/optimize', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ preferAi: true, apply: false })
    });
    expect(metaOptimize.status).toBe(400);
    expect(String(metaOptimize.body.error)).toContain('云元数据');
    expect(calls.length).toBe(callsBeforeMetadata);

    // Public managed channels continue to work for normal users.
    const publicSave = await reqJson(app, '/api/v1/admin/managed-ai/configs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'PublicManaged',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'sk-route-test-public',
        model: 'public-model',
        enabled: true,
        isActive: true
      })
    });
    expect(publicSave.status).toBe(200);

    const callsBeforePublic = calls.length;
    const publicProbe = await reqJson(app, '/api/v1/ai/test', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({})
    });
    expect(publicProbe.status).toBe(200);
    expect(publicProbe.body.ok).toBe(true);

    const interpretPublic = await reqJson(app, '/api/v1/ai/interpret', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ chartId, stream: false })
    });
    expect(interpretPublic.status).toBe(200);
    expect(calls.length).toBeGreaterThan(callsBeforePublic);
    expect(calls.slice(callsBeforePublic).every((call) => call.url.startsWith('https://8.8.8.8/v1'))).toBe(true);
  });
});
