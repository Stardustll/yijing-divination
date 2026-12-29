import { afterEach, describe, expect, it } from 'vitest';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];

function spawnApp(): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'conflict-preview-master-key-012345',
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

describe('Feature Batch 3: Sync preflight non-secret cloudPreview', () => {
  it('attaches human-readable cloudPreview on conflicts and never leaks AI API keys', async () => {
    const { app } = spawnApp();
    const login = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'admin', password: 'AdminPassword123!' })
    });
    const headers = { Authorization: `Bearer ${String(login.body.token)}` };

    const cast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'preview-seed', question: '云端占问冲突测试' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);
    await reqJson(app, `/api/v1/readings/${chartId}/meta`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ starred: true, tags: ['重点', '复盘'], remindAt: '2026-12-31' })
    });
    await reqJson(app, `/api/v1/readings/${chartId}/verification`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ outcome: 'accurate', accuracyScore: 5, timingMatch: 'exact', actualEvent: '云端应验事件', userNotes: '云端备注' })
    });
    const secretKey = 'sk-super-secret-never-preview-987654';
    await reqJson(app, '/api/v1/ai/configs', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'PreviewAI',
        provider: 'custom',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: secretKey,
        model: 'preview-model-v1',
        isActive: true
      })
    });

    const preflight = await reqJson(app, '/api/v1/sync/preflight', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: 3,
        cursor: 0,
        deviceId: 'device-preview-test',
        localKeys: [
          { entity: 'readings', key: chartId, syncSeq: 0, updatedAt: '2026-06-01T00:00:00.000Z', contentHash: 'a'.repeat(64), deleted: false },
          { entity: 'verifications', key: chartId, syncSeq: 0, updatedAt: '2026-06-01T00:00:00.000Z', contentHash: 'b'.repeat(64), deleted: false },
          { entity: 'aiConfigs', key: 'PreviewAI', syncSeq: 0, updatedAt: '2026-06-01T00:00:00.000Z', contentHash: 'c'.repeat(64), deleted: false }
        ]
      })
    });
    expect(preflight.status, JSON.stringify(preflight.body)).toBe(200);
    const conflicts = (preflight.body.conflicts ?? []) as Array<{
      entity: string;
      key: string;
      cloudPreview?: Record<string, string>;
    }>;
    const readingConflict = conflicts.find((c) => c.entity === 'readings' && c.key === chartId);
    expect(readingConflict?.cloudPreview).toMatchObject({
      占问: '云端占问冲突测试',
      收藏: '是',
      标签: '重点、复盘',
      应期提醒: '2026-12-31'
    });

    const verConflict = conflicts.find((c) => c.entity === 'verifications' && c.key === chartId);
    expect(verConflict?.cloudPreview).toMatchObject({
      验卦结果: 'accurate',
      评分: '5',
      应期符合: 'exact',
      实际情况: '云端应验事件',
      复盘备注: '云端备注'
    });

    const aiConflict = conflicts.find((c) => c.entity === 'aiConfigs' && c.key === 'PreviewAI');
    expect(aiConflict?.cloudPreview).toMatchObject({
      通道名: 'PreviewAI',
      服务商: 'custom',
      模型: 'preview-model-v1',
      启用状态: '启用中'
    });
    const rawPreview = JSON.stringify(aiConflict?.cloudPreview ?? {});
    expect(rawPreview).not.toContain(secretKey);
    expect(rawPreview).not.toContain('enc:v1:');
    expect(rawPreview.toLowerCase()).not.toContain('apikey');
    expect(rawPreview.toLowerCase()).not.toContain('api_key');
  });
});
