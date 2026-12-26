import { afterEach, describe, expect, it } from 'vitest';
import { divine } from '@yijing/core';
import { SYNC_PROTOCOL_VERSION, SyncPreflightResponseSchema, SyncPushPullResponseSchema } from '@yijing/contracts';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];

function spawnApp(): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'sync-v3-master-key-abcdef123456',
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

describe('Sync Protocol v3 (preflight, monotonic cursor, conflicts local/cloud/both, tombstones, encrypted API key sync)', () => {
  it('completes full multi-device Sync v3 lifecycle with preflight, monotonic syncSeq cursor, conflict decisions, tombstones, and API key sync', async () => {
    const { app, db } = spawnApp();
    const reg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'syncuser', password: 'Password123' })
    });
    const token = String(reg.body.token);
    const userId = String((reg.body.user as Record<string, unknown>).id);
    const headers = { Authorization: `Bearer ${token}` };

    const chartA = divine({ mode: 'liuyao', method: 'coins', seed: 'sync-a', question: '设备A首卦', datetime: '2026-04-06T10:00:00+08:00' });
    const t1 = '2026-04-06T10:01:00.000Z';

    // Device A pushes reading + verification + interpretation + personal AI config (with plaintext key)
    const pushA = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'device-A',
        includeAiKeys: true,
        changes: {
          readings: [
            {
              chartId: chartA.chartId,
              createdAt: t1,
              updatedAt: t1,
              deletedAt: null,
              mode: chartA.mode,
              method: chartA.method,
              question: chartA.question,
              categoryId: chartA.category.id,
              categoryName: chartA.category.name,
              benName: chartA.hexagrams.ben.fullName,
              bianName: chartA.hexagrams.bian?.fullName || '',
              ruleSummary: chartA.liuyao?.diagnosis.summary || '',
              strategyVersion: 1,
              chart: chartA
            }
          ],
          verifications: [
            {
              chartId: chartA.chartId,
              outcome: 'accurate',
              accuracyScore: 5,
              timingMatch: 'exact',
              actualEvent: '如期实现',
              feedbackTags: ['用神准确'],
              userNotes: '首测准确',
              createdAt: t1,
              updatedAt: t1,
              deletedAt: null
            }
          ],
          interpretations: [
            {
              clientUid: 'uid-interp-001',
              chartId: chartA.chartId,
              role: 'assistant',
              content: 'AI 解卦内容',
              providerName: 'deepseek',
              model: 'deepseek-v4-pro',
              strategyVersion: 1,
              promptSnapshot: null,
              usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
              createdAt: t1
            }
          ],
          strategies: [],
          aiConfigs: [
            {
              name: 'Sync DeepSeek',
              provider: 'deepseek',
              baseUrl: 'https://api.deepseek.com/v1',
              apiKey: 'sk-sync-secret-1234567890',
              hasApiKey: true,
              model: 'deepseek-v4-pro',
              contextWindow: 1048576,
              reasoningEffort: 'medium',
              isActive: true,
              createdAt: t1,
              updatedAt: t1,
              deletedAt: null
            }
          ]
        }
      })
    });
    expect(pushA.status).toBe(200);
    expect(SyncPushPullResponseSchema.safeParse(pushA.body).success).toBe(true);
    const cursorAfterA = Number(pushA.body.nextCursor);
    expect(cursorAfterA).toBeGreaterThan(0);

    // Verify API key is stored encrypted at rest in SQLite
    const storedKeyRow = db.client.sqlite.prepare("SELECT api_key FROM ai_configs WHERE owner_id = ? AND name = 'Sync DeepSeek'").get(userId) as { api_key: string };
    expect(storedKeyRow.api_key.startsWith('enc:v1:')).toBe(true);

    // Device B runs GET /preflight -> receives entity keys + updatedAt + contentHash + serverCursor
    const getPreflight = await reqJson(app, '/api/v1/sync/preflight?cursor=0', { headers });
    expect(getPreflight.status).toBe(200);
    expect(SyncPreflightResponseSchema.safeParse(getPreflight.body).success).toBe(true);
    expect(getPreflight.body.serverCursor).toBe(cursorAfterA);
    const cloudKeys = getPreflight.body.cloudKeys as Array<Record<string, unknown>>;
    expect(cloudKeys.some((k) => k.entity === 'readings' && k.key === chartA.chartId && typeof k.contentHash === 'string')).toBe(true);

    // Device B pulls from cursor=0 with includeAiKeys=true -> receives reading, verification, interpretation & decrypted key
    const pullB = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'device-B',
        includeAiKeys: true,
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
      })
    });
    expect(pullB.status).toBe(200);
    const changesB = pullB.body.changes as Record<string, Array<Record<string, unknown>>>;
    expect(changesB.readings).toHaveLength(1);
    expect(changesB.interpretations).toHaveLength(1);
    expect(changesB.aiConfigs[0]?.apiKey).toBe('sk-sync-secret-1234567890');

    // Re-pushing identical clientUid interpretation is idempotent (0 new duplicates)
    const idempPush = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: cursorAfterA,
        deviceId: 'device-A',
        includeAiKeys: false,
        changes: {
          readings: [],
          verifications: [],
          interpretations: [
            {
              clientUid: 'uid-interp-001',
              chartId: chartA.chartId,
              role: 'assistant',
              content: 'AI 解卦内容',
              providerName: 'deepseek',
              model: 'deepseek-v4-pro',
              strategyVersion: 1,
              promptSnapshot: null,
              usage: null,
              createdAt: t1
            }
          ],
          strategies: [],
          aiConfigs: []
        }
      })
    });
    expect((idempPush.body.report as Record<string, unknown>).idempotent).toBe(true);

    // Conflict resolution: Device B submits conflicting reading with decision='both' -> clones without losing cloud version
    const t2 = '2026-04-06T10:05:00.000Z';
    const preflightConflict = await reqJson(app, '/api/v1/sync/preflight', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        deviceId: 'device-B',
        cursor: 0,
        localKeys: [
          { entity: 'readings', key: chartA.chartId, syncSeq: 0, updatedAt: t2, contentHash: 'deadbeefdeadbeefdeadbeefdeadbeef', deleted: false }
        ]
      })
    });
    expect((preflightConflict.body.conflicts as unknown[]).length).toBe(1);

    const bothRes = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: cursorAfterA,
        deviceId: 'device-B',
        conflictDecisions: [{ entity: 'readings', key: chartA.chartId, decision: 'both' }],
        changes: {
          readings: [
            {
              chartId: chartA.chartId,
              createdAt: t1,
              updatedAt: t2,
              deletedAt: null,
              mode: chartA.mode,
              method: chartA.method,
              question: '设备B并发修改版本',
              categoryId: chartA.category.id,
              categoryName: chartA.category.name,
              benName: chartA.hexagrams.ben.fullName,
              bianName: chartA.hexagrams.bian?.fullName || '',
              ruleSummary: '',
              strategyVersion: 1,
              chart: chartA
            }
          ],
          verifications: [],
          interpretations: [],
          strategies: [],
          aiConfigs: []
        }
      })
    });
    expect(bothRes.status).toBe(200);
    const listAfterBoth = await reqJson(app, '/api/v1/readings', { headers });
    expect(listAfterBoth.body.total).toBe(2);

    // Tombstone propagation deletes reading on server and emits tombstone to next pull
    const cursorBeforeDelete = Number(bothRes.body.nextCursor);
    const t3 = '2026-04-06T10:10:00.000Z';
    await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: cursorBeforeDelete,
        deviceId: 'device-A',
        tombstones: [{ entity: 'readings', key: chartA.chartId, deletedAt: t3 }],
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
      })
    });

    const pullTombstone = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: cursorBeforeDelete,
        deviceId: 'device-B',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
      })
    });
    const tombstones = pullTombstone.body.tombstones as Array<Record<string, unknown>>;
    expect(tombstones.some((t) => t.entity === 'readings' && t.key === chartA.chartId)).toBe(true);

    // Admin targeted strategy deployment surfaces `strategyDeployment` in Sync v3 push-pull response!
    const adminLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'admin', password: 'AdminPassword123!' })
    });
    await reqJson(app, '/api/v1/admin/strategy-cohort/manual', {
      method: 'POST',
      headers: { Authorization: `Bearer ${String(adminLogin.body.token)}` },
      body: JSON.stringify({
        targetScope: 'selected_users',
        userIds: [userId],
        patch: { meihuaWeights: { seasonalQiWeight: 1.55 } },
        apply: true
      })
    });
    const pullDeployment = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: Number(pullTombstone.body.nextCursor),
        deviceId: 'device-A',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
      })
    });
    expect(pullDeployment.body.strategyDeployment).not.toBeNull();
    expect(((pullDeployment.body.strategyDeployment as Record<string, unknown>).strategy as Record<string, unknown>).version).toBe(2);
  });
});
