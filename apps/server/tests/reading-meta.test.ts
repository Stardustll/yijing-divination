import { afterEach, describe, expect, it } from 'vitest';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];

function spawnApp(): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'reading-meta-master-key-0123456789',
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

async function login(app: ServerAppInstance['app'], account: string, password: string) {
  const res = await reqJson(app, '/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ account, password })
  });
  return { Authorization: `Bearer ${String(res.body.token)}` };
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Feature Batch 2: Reading metadata, filtering, and Sync v3 round-trip', () => {
  it('supports PATCH /api/v1/readings/:chartId/meta with owner isolation and GET filtering', async () => {
    const { app, db } = spawnApp();
    const adminHeaders = await login(app, 'admin', 'AdminPassword123!');

    await reqJson(app, '/api/v1/admin/users-access/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'other', password: 'Password123', displayName: '他者' })
    });
    const otherHeaders = await login(app, 'other', 'Password123');

    const r1 = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'meta-1', question: '事业变动' })
    });
    const id1 = String((r1.body.chart as Record<string, unknown>).chartId);
    const r2 = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ mode: 'meihua', method: 'numbers', numbers: [3, 5], question: '合作洽谈' })
    });
    const id2 = String((r2.body.chart as Record<string, unknown>).chartId);

    // Owner isolation: other user cannot update admin's reading metadata.
    const crossTenant = await reqJson(app, `/api/v1/readings/${id1}/meta`, {
      method: 'PATCH',
      headers: otherHeaders,
      body: JSON.stringify({ starred: true })
    });
    expect(crossTenant.status).toBe(404);

    // Set deterministic created_at dates for date-range filtering.
    db.client.sqlite.prepare('UPDATE readings SET created_at = ? WHERE chart_id = ?').run('2026-01-10T08:00:00.000Z', id1);
    db.client.sqlite.prepare('UPDATE readings SET created_at = ? WHERE chart_id = ?').run('2026-02-20T08:00:00.000Z', id2);

    const patched = await reqJson(app, `/api/v1/readings/${id1}/meta`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ starred: true, tags: ['求职', '重点'], remindAt: '2020-01-01' })
    });
    expect(patched.status).toBe(200);
    expect(patched.body.reading).toMatchObject({
      chartId: id1,
      starred: true,
      tags: ['求职', '重点'],
      remindAt: '2020-01-01'
    });

    const starredOnly = await reqJson(app, '/api/v1/readings?starred=true', { headers: adminHeaders });
    expect((starredOnly.body.items as Array<{ chartId: string }>).map((i) => i.chartId)).toEqual([id1]);

    const unstarredOnly = await reqJson(app, '/api/v1/readings?starred=false', { headers: adminHeaders });
    expect((unstarredOnly.body.items as Array<{ chartId: string }>).map((i) => i.chartId)).toEqual([id2]);

    const byTag = await reqJson(app, '/api/v1/readings?tag=%E6%B1%82%E8%81%8C', { headers: adminHeaders });
    expect((byTag.body.items as Array<{ chartId: string }>).map((i) => i.chartId)).toEqual([id1]);

    const byDate = await reqJson(app, '/api/v1/readings?from=2026-02-01&to=2026-02-28', { headers: adminHeaders });
    expect((byDate.body.items as Array<{ chartId: string }>).map((i) => i.chartId)).toEqual([id2]);

    const dueOnly = await reqJson(app, '/api/v1/readings?dueRemindOnly=true', { headers: adminHeaders });
    expect((dueOnly.body.items as Array<{ chartId: string }>).map((i) => i.chartId)).toEqual([id1]);

    // After verifying id1, dueRemindOnly excludes it.
    await reqJson(app, `/api/v1/readings/${id1}/verification`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ outcome: 'accurate', accuracyScore: 5, timingMatch: 'exact' })
    });
    const dueAfterVerify = await reqJson(app, '/api/v1/readings?dueRemindOnly=true', { headers: adminHeaders });
    expect(dueAfterVerify.body.items).toEqual([]);
  });

  it('round-trips starred, tags, and remindAt via Sync v3 push/pull', async () => {
    const { app } = spawnApp();
    const adminHeaders = await login(app, 'admin', 'AdminPassword123!');

    const created = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'meta-sync', question: '同步元信息' })
    });
    const chartId = String((created.body.chart as Record<string, unknown>).chartId);
    const updated = await reqJson(app, `/api/v1/readings/${chartId}/meta`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ starred: true, tags: ['长期', '复盘'], remindAt: '2026-12-31' })
    });
    expect(updated.status).toBe(200);

    const pull = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        protocolVersion: 3,
        cursor: 0,
        deviceId: 'device-meta-pull',
        changes: { strategies: [], readings: [], verifications: [], interpretations: [], aiConfigs: [] }
      })
    });
    expect(pull.status, JSON.stringify(pull.body)).toBe(200);
    const pulledReadings = ((pull.body.changes as Record<string, unknown>).readings ?? []) as Array<Record<string, unknown>>;
    const matched = pulledReadings.find((r) => r.chartId === chartId);
    expect(matched).toMatchObject({
      chartId,
      starred: true,
      tags: ['长期', '复盘'],
      remindAt: '2026-12-31'
    });

    const pushedUpdatedAt = new Date(Date.parse(String(matched!.updatedAt)) + 1000).toISOString();
    const push = await reqJson(app, '/api/v1/sync/push-pull', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        protocolVersion: 3,
        cursor: Number(pull.body.nextCursor),
        deviceId: 'device-meta-push',
        changes: {
          readings: [{ ...matched, updatedAt: pushedUpdatedAt, starred: false, tags: ['归档'], remindAt: '2027-01-15' }]
        }
      })
    });
    expect(push.status, JSON.stringify(push.body)).toBe(200);

    const afterPush = await reqJson(app, `/api/v1/readings/${chartId}`, { headers: adminHeaders });
    expect(afterPush.status).toBe(200);
    expect(afterPush.body.reading).toMatchObject({
      chartId,
      starred: false,
      tags: ['归档'],
      remindAt: '2027-01-15'
    });
  });
});
