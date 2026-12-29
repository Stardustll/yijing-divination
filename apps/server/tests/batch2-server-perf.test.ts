import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import type { HttpTransport } from '@yijing/ai';
import {
  SyncPreflightResponseSchema,
  SYNC_PROTOCOL_VERSION
} from '@yijing/contracts';
import { computeRecordContentHashSync } from '@yijing/sync';
import { createServerApp, type ServerAppInstance } from '../src/app.js';
import { generateSessionToken, hashToken } from '../src/security/auth-crypto.js';

const apps: ServerAppInstance[] = [];
const ADMIN_PASSWORD = '{{SECRET_6vqmb4aa}}';

function spawnApp(opts: Parameters<typeof createServerApp>[0] = {}): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'perf-master-key-0123456789abcdef',
    adminUsername: 'perfadmin',
    adminPassword: ADMIN_PASSWORD,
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

async function login(app: ServerAppInstance['app'], account: string, password: string) {
  const res = await reqJson(app, '/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ account, password })
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return {
    token: String(res.body.token),
    headers: { Authorization: `Bearer ${String(res.body.token)}` } as Record<string, string>,
    userId: String((res.body.user as Record<string, unknown>).id)
  };
}

async function registerUser(app: ServerAppInstance['app'], username: string) {
  const res = await reqJson(app, '/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'B1UserPassw0rd!2026' })
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return {
    token: String(res.body.token),
    headers: { Authorization: `Bearer ${String(res.body.token)}` } as Record<string, string>,
    userId: String((res.body.user as Record<string, unknown>).id)
  };
}

function instrument(inst: ServerAppInstance) {
  const sqlite = inst.db.client.sqlite;
  const original = sqlite.prepare.bind(sqlite);
  const stats = { count: 0, sqls: [] as string[] };
  (sqlite as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
    stats.count += 1;
    stats.sqls.push(sql);
    return original(sql);
  };
  return {
    stats,
    reset() {
      stats.count = 0;
      stats.sqls = [];
    }
  };
}

function seedReading(
  inst: ServerAppInstance,
  ownerId: string,
  chartId: string,
  createdAt: string,
  options: {
    question?: string;
    chartJson?: string;
    mode?: string;
    outcome?: string | null;
    score?: number | null;
    tags?: string[];
    notes?: string;
    actualEvent?: string;
    readingDeletedAt?: string | null;
    verificationDeletedAt?: string | null;
    syncSeq?: number;
  } = {}
) {
  const sqlite = inst.db.client.sqlite;
  const mode = options.mode || 'liuyao';
  const chartJson = options.chartJson || JSON.stringify({
    chartId,
    mode,
    question: options.question || `问题 ${chartId}`,
    liuyao: { diagnosis: { trend: '吉', summary: `诊断 ${chartId}`, evidenceChain: [{ title: '用神旺相' }] } }
  });
  sqlite.prepare(`
    INSERT INTO readings (chart_id, owner_id, created_at, updated_at, deleted_at, sync_seq, mode, method,
      question, category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'coins', ?, 'general', '综合占问', '乾为天', '', ?, '摘要', NULL)
  `).run(chartId, ownerId, createdAt, createdAt, options.readingDeletedAt ?? null, options.syncSeq ?? 1, mode, options.question || '', chartJson);
  if (options.outcome !== null && options.outcome !== undefined) {
    sqlite.prepare(`
      INSERT INTO verifications (chart_id, owner_id, outcome, accuracy_score, timing_match, actual_event,
        feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq)
      VALUES (?, ?, ?, ?, 'exact', ?, ?, ?, ?, ?, ?, ?)
    `).run(
      chartId,
      ownerId,
      options.outcome,
      options.score ?? null,
      options.actualEvent ?? '',
      JSON.stringify(options.tags ?? []),
      options.notes ?? '',
      createdAt,
      createdAt,
      options.verificationDeletedAt ?? null,
      options.syncSeq ?? 1
    );
  }
}

function expectedAccountStats(inst: ServerAppInstance, ownerId: string) {
  const sqlite = inst.db.client.sqlite;
  const rows = sqlite.prepare(`
    SELECT v.outcome, v.accuracy_score
    FROM readings r
    LEFT JOIN verifications v ON v.owner_id = r.owner_id AND v.chart_id = r.chart_id AND v.deleted_at IS NULL
    WHERE r.owner_id = ? AND r.deleted_at IS NULL
  `).all(ownerId) as Array<{ outcome: string | null; accuracy_score: number | null }>;
  let verifiedCount = 0;
  let weighted = 0;
  for (const row of rows) {
    if (row.outcome === 'accurate') {
      verifiedCount += 1;
      weighted += 1;
    } else if (row.outcome === 'partial') {
      verifiedCount += 1;
      weighted += 0.5;
    } else if (row.outcome === 'inaccurate') {
      verifiedCount += 1;
    }
  }
  return {
    readingsCount: rows.length,
    verifiedCount,
    accuracyRate: verifiedCount > 0 ? Math.round((weighted / verifiedCount) * 10000) / 10000 : 0
  };
}

function effectiveStatus(row: {
  status: string;
  expires_at: string | null;
  max_uses: number;
  used_count: number;
}, nowMs: number): string {
  if (row.status === 'revoked') return 'revoked';
  if (row.expires_at && Date.parse(row.expires_at) <= nowMs) return 'expired';
  if (row.max_uses > 0 && row.used_count >= row.max_uses) return 'exhausted';
  return 'active';
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Batch 2 server perf: SS-18 SQL aggregation and bounded related cases', () => {
  it('returns identical account stats and recent verified cases with bounded SQL work on large datasets', async () => {
    const inst = spawnApp();
    const user = await registerUser(inst.app, 'perfprofile');
    const sqlite = inst.db.client.sqlite;
    const base = Date.now() - 500_000;
    for (let i = 0; i < 120; i += 1) {
      const id = `STAT-${String(i).padStart(4, '0')}`;
      const ts = new Date(base + i * 1000).toISOString();
      const outcome = i % 4 === 0 ? 'accurate' : (i % 4 === 1 ? 'partial' : (i % 4 === 2 ? 'inaccurate' : 'pending'));
      const substantive = i % 3 === 0;
      seedReading(inst, user.userId, id, ts, {
        outcome,
        score: outcome === 'pending' ? null : 3 + (i % 3),
        tags: substantive ? ['用神准确'] : [],
        notes: substantive && i % 6 === 0 ? `备注 ${i}` : '',
        actualEvent: substantive ? `应验 ${i}` : '',
        readingDeletedAt: i === 119 ? ts : null,
        verificationDeletedAt: i === 118 ? ts : null,
        syncSeq: i + 1
      });
      if (i % 5 === 0) {
        sqlite.prepare(`
          INSERT INTO ai_interpretations (owner_id, client_uid, chart_id, role, content, provider_name, model,
            strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq)
          VALUES (?, ?, ?, 'assistant', ?, 'mock', 'm1', NULL, NULL, NULL, ?, ?)
        `).run(user.userId, `stat-uid-${i}`, id, `AI 解读 ${i}`, ts, i + 1);
      }
    }
    // Warm baseline strategy creation, then verify query count is constant.
    inst.db.auth.getUserAccountStats(user.userId, 'user');
    const probe = instrument(inst);
    probe.reset();
    const stats = inst.db.auth.getUserAccountStats(user.userId, 'user');
    const statsQueries = probe.stats.count;
    const expected = expectedAccountStats(inst, user.userId);
    expect({ readingsCount: stats.readingsCount, verifiedCount: stats.verifiedCount, accuracyRate: stats.accuracyRate }).toEqual(expected);
    expect(statsQueries).toBeLessThanOrEqual(12);

    probe.reset();
    const recent = inst.db.readings.listRecentVerifiedCases(user.userId, 30);
    const recentQueries = probe.stats.count;
    const full = inst.db.readings.getVerificationAnalytics(user.userId).recentVerifiedCases;
    expect(recent).toEqual(full);
    expect(recent).toHaveLength(30);
    expect(recentQueries).toBeLessThanOrEqual(3);
    expect(recent.some((item) => item.diagnosisSummary && item.diagnosisSummary.includes('诊断'))).toBe(true);
    expect(recent.some((item) => item.lastAiReadingExcerpt && item.lastAiReadingExcerpt.includes('AI 解读'))).toBe(true);

    const me = await reqJson(inst.app, '/api/v1/auth/me', { headers: user.headers });
    expect(me.status).toBe(200);
    expect(me.body.stats).toMatchObject(expected);
  });
});

describe('Batch 2 server perf: SS-19 admin aggregation, batching and SQL pagination', () => {
  it('computes managed stats and overview with fixed queries and exposes SQL-filtered/paginated lists', async () => {
    const inst = spawnApp();
    const admin = await login(inst.app, 'perfadmin', ADMIN_PASSWORD);
    const sqlite = inst.db.client.sqlite;
    const now = Date.now();
    const tsAt = (offsetSec: number) => new Date(now + offsetSec * 1000).toISOString();

    const insertUserStmt = sqlite.prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, 'x', 'user', 'active', ?, ?)"
    );
    for (let i = 0; i < 40; i += 1) insertUserStmt.run(`perf_u_${i}`, `perf_u_${i}`, `用户${i}`, tsAt(-5000 + i), tsAt(0));
    // Personal flag: even indices have active personal config.
    const insertConfig = sqlite.prepare(`
      INSERT INTO ai_configs (owner_id, name, provider, base_url, api_key, model, context_window, reasoning_effort,
        is_active, enabled, distribution_scope, target_user_ids_json, description, created_at, updated_at, deleted_at)
      VALUES (?, ?, 'custom', 'https://example.com/v1', '', 'm1', 131072, 'auto', ?, ?, ?, ?, '', ?, ?, NULL)
    `);
    for (let i = 0; i < 40; i += 2) insertConfig.run(`perf_u_${i}`, 'Personal', 1, 1, 'all_users', '[]', tsAt(0), tsAt(0));
    // Global managed configs: 1 all_users active + 2 selected_users targeting one user.
    insertConfig.run('__global_ai__', 'Global All', 1, 1, 'all_users', '[]', tsAt(0), tsAt(0));
    insertConfig.run('__global_ai__', 'Global Targeted', 0, 1, 'selected_users', JSON.stringify(['perf_u_3', 'perf_u_5']), tsAt(0), tsAt(0));
    insertConfig.run('__global_ai__', 'Global Admins', 0, 1, 'admins_only', '[]', tsAt(0), tsAt(0));

    for (let i = 0; i < 180; i += 1) {
      const owner = i % 3 === 0 ? admin.userId : `perf_u_${i % 40}`;
      const id = `APERF-${String(i).padStart(4, '0')}`;
      seedReading(inst, owner, id, tsAt(-1000 + i), {
        outcome: i % 2 === 0 ? 'accurate' : 'partial',
        score: 5,
        tags: ['用神准确'],
        syncSeq: i + 1
      });
    }
    for (let i = 0; i < 70; i += 1) {
      const invId = `perf_inv_${i}`;
      const status = i % 3 === 0 ? 'revoked' : 'active';
      const expiresAt = i % 5 === 0 ? tsAt(-100) : tsAt(3600);
      const maxUses = i % 4 === 0 ? 0 : 2;
      const usedCount = i % 4 === 0 ? 5 : (i % 2);
      sqlite.prepare(`
        INSERT INTO invitations (id, code, created_by, created_by_role, role, auto_approve, max_uses, used_count,
          bound_email, note, status, expires_at, created_at, updated_at)
        VALUES (?, ?, ?, 'admin', 'user', 1, ?, ?, NULL, ?, ?, ?, ?, ?)
      `).run(invId, `PINV-${i}`, admin.userId, maxUses, usedCount, i % 2 === 0 ? `note-${i}` : '', status, expiresAt, tsAt(-2000 + i), tsAt(-2000 + i));
      if (i % 2 === 0) {
        sqlite.prepare('INSERT INTO invitation_usages (invitation_id, code, user_id, username, used_at) VALUES (?, ?, ?, ?, ?)')
          .run(invId, `PINV-${i}`, `perf_u_${i}`, `perf_u_${i}`, tsAt(-2000 + i));
      }
    }
    for (let i = 0; i < 65; i += 1) {
      const status = i % 3 === 0 ? 'revoked' : 'active';
      const expiresAt = i % 5 === 0 ? tsAt(-100) : tsAt(3600);
      const maxUses = i % 4 === 0 ? 0 : 2;
      const usedCount = i % 4 === 0 ? 5 : (i % 2);
      sqlite.prepare(`
        INSERT INTO access_codes (id, code, created_by, max_uses, used_count, session_hours, note, status, expires_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 24, ?, ?, ?, ?, ?)
      `).run(`perf_ac_${i}`, `PAC-${i}`, admin.userId, maxUses, usedCount, `acnote-${i}`, status, expiresAt, tsAt(-3000 + i), tsAt(-3000 + i));
    }
    sqlite.prepare(`
      INSERT INTO announcements (id, title, content, level, audience, dismissible, pinned, enabled, created_at, updated_at)
      VALUES ('perf_ann_active', '活跃公告', '内容', 'info', 'all', 1, 0, 1, ?, ?),
             ('perf_ann_expired', '过期公告', '内容', 'info', 'all', 1, 0, 1, ?, ?),
             ('perf_ann_disabled', '停用公告', '内容', 'info', 'all', 1, 0, 0, ?, ?)
    `).run(tsAt(0), tsAt(0), tsAt(-5000), tsAt(-5000), tsAt(0), tsAt(0));
    sqlite.prepare("UPDATE announcements SET expires_at = ?, starts_at = NULL WHERE id = 'perf_ann_expired'").run(tsAt(-10));
    sqlite.prepare("UPDATE announcements SET starts_at = ?, expires_at = NULL WHERE id = 'perf_ann_active'").run(tsAt(-10));

    const probe = instrument(inst);
    probe.reset();
    const managed = inst.db.ai.getManagedAiStats();
    const managedQueries = probe.stats.count;
    expect(managedQueries).toBeLessThanOrEqual(12);
    expect(managed.activeUsersTotal).toBe(41);
    expect(managed.usingPersonalAiUsers).toBe(20);
    // 20 odd-index users + admin are covered by Global All (targeted users are already included).
    expect(managed.coveredByManagedUsers).toBe(21);
    expect(managed.uncoveredUsers).toBe(0);

    probe.reset();
    const overview = inst.db.admin.getAdminOverview();
    const overviewQueries = probe.stats.count;
    expect(overviewQueries).toBeLessThanOrEqual(30);

    const nowMs = Date.now();
    const invRows = sqlite.prepare('SELECT status, expires_at, max_uses, used_count FROM invitations').all() as Array<{
      status: string; expires_at: string | null; max_uses: number; used_count: number;
    }>;
    const acRows = sqlite.prepare('SELECT status, expires_at, max_uses, used_count FROM access_codes').all() as Parameters<typeof effectiveStatus>[0][];
    expect(overview.activeInvitesCount).toBe(invRows.filter((r) => effectiveStatus(r, nowMs) === 'active').length);
    expect(overview.accessCodesActiveCount).toBe(acRows.filter((r) => effectiveStatus(r, nowMs) === 'active').length);
    expect(overview.totalInviteUsages).toBe(invRows.reduce((sum, row) => sum + row.used_count, 0));
    const readingAgg = sqlite.prepare(`
      SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN v.outcome IN ('accurate','partial','inaccurate') THEN 1 ELSE 0 END), 0) AS verified,
        COALESCE(SUM(CASE WHEN v.outcome = 'accurate' THEN 1.0 WHEN v.outcome = 'partial' THEN 0.5 ELSE 0 END), 0) AS weighted,
        COUNT(v.accuracy_score) AS sc,
        COALESCE(SUM(v.accuracy_score), 0) AS ss
      FROM readings r
      LEFT JOIN verifications v ON v.chart_id = r.chart_id AND v.owner_id = r.owner_id AND v.deleted_at IS NULL
      WHERE r.deleted_at IS NULL AND r.owner_id NOT LIKE 'guest_%'
    `).get() as { total: number; verified: number; weighted: number; sc: number; ss: number };
    expect(overview.totalReadings).toBe(Number(readingAgg.total));
    expect(overview.verifiedReadings).toBe(Number(readingAgg.verified));
    expect(overview.globalAccuracyRate).toBe(Math.round((Number(readingAgg.weighted) / Number(readingAgg.verified)) * 10000) / 10000);
    expect(overview.averageScore).toBe(Math.round((Number(readingAgg.ss) / Number(readingAgg.sc)) * 100) / 100);
    expect(overview.activeAnnouncementsCount).toBe(1);
    expect(overview.managedAi.defaultConfigName).toBe('Global All');

    probe.reset();
    const userPage = inst.db.admin.queryUsersAdmin({ limit: 30, offset: 0, sortBy: 'username_asc' });
    const userPageQueries = probe.stats.count;
    expect(userPageQueries).toBeLessThanOrEqual(12);
    expect(userPage.items).toHaveLength(30);
    const pageIndexById = new Map(userPage.items.map((item) => [item.id, item]));
    expect(pageIndexById.get('perf_u_0')?.aiAccessMode).toBe('personal');
    expect(pageIndexById.get('perf_u_1')?.aiAccessMode).toBe('managed_global');
    expect(pageIndexById.get('perf_u_3')?.aiAccessMode).toBe('managed_targeted');
    expect(pageIndexById.get('perf_u_3')?.aiEffectiveLabel).toContain('Global Targeted');

    const activeCodesExpected = acRows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) => effectiveStatus(row, nowMs) === 'active');
    const codesPage = inst.db.auth.listAccessCodesAdmin({ status: 'active', limit: 10, offset: 5 });
    expect(codesPage.total).toBe(activeCodesExpected.length);
    expect(codesPage.items).toHaveLength(10);
    expect(codesPage.items.every((item) => item.effectiveStatus === 'active')).toBe(true);
    const codesSearch = inst.db.auth.listAccessCodesAdmin({ search: 'acnote-1', limit: 50, offset: 0 });
    expect(codesSearch.total).toBeGreaterThan(0);
    expect(codesSearch.items.every((item) => item.note.includes('acnote-1'))).toBe(true);
    const codesSecondPage = inst.db.auth.listAccessCodesAdmin({ status: 'active', limit: 10, offset: 15 });
    expect(codesSecondPage.items.map((item) => item.id)).not.toEqual(codesPage.items.map((item) => item.id));

    const invitationsActive = inst.db.auth.listInvitationsAdmin({ status: 'active' });
    expect(invitationsActive.total).toBe(invRows.filter((row) => effectiveStatus(row, nowMs) === 'active').length);
    expect(invitationsActive.items.every((item) => item.effectiveStatus === 'active')).toBe(true);
    const invitationsSearch = inst.db.auth.listInvitationsAdmin({ search: 'PINV-1' });
    expect(invitationsSearch.items.length).toBeGreaterThan(0);
    expect(invitationsSearch.items.every((item) => item.code.includes('PINV-1') || item.note.includes('PINV-1'))).toBe(true);
  });
});

describe('Batch 2 server perf: SS-20 sync preflight cache, bounded cloudKeys and batched pushPull', () => {
  it('caches reading contentHash without changing hash rules and avoids chart_json on warm preflight', async () => {
    const inst = spawnApp();
    const user = await registerUser(inst.app, 'perfsync');
    const sqlite = inst.db.client.sqlite;
    const base = Date.now() - 400_000;
    for (let i = 0; i < 60; i += 1) {
      const id = `SYNCP-${String(i).padStart(4, '0')}`;
      seedReading(inst, user.userId, id, new Date(base + i * 1000).toISOString(), {
        question: `同步预检 ${i}`,
        chartJson: JSON.stringify({ chartId: id, mode: 'liuyao', question: `同步预检 ${i}`, payload: 'z'.repeat(1024) }),
        outcome: i % 2 === 0 ? 'accurate' : null,
        score: 5,
        syncSeq: i + 1
      });
    }
    // Seed child tables out of natural key order to lock deterministic cloudKeys ordering.
    sqlite.prepare(`
      INSERT INTO ai_interpretations (owner_id, client_uid, chart_id, role, content, provider_name, model,
        strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq)
      VALUES (?, ?, ?, 'assistant', 'contenu', 'mock', 'm1', NULL, NULL, NULL, ?, ?)
    `).run(user.userId, 'c-uid', 'SYNCP-0000', new Date(base).toISOString(), 100);
    sqlite.prepare(`
      INSERT INTO ai_interpretations (owner_id, client_uid, chart_id, role, content, provider_name, model,
        strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq)
      VALUES (?, ?, ?, 'assistant', 'contenu', 'mock', 'm1', NULL, NULL, NULL, ?, ?)
    `).run(user.userId, 'b-uid', 'SYNCP-0002', new Date(base + 2000).toISOString(), 101);
    sqlite.prepare(`
      INSERT INTO ai_interpretations (owner_id, client_uid, chart_id, role, content, provider_name, model,
        strategy_version_id, prompt_snapshot, usage_json, created_at, sync_seq)
      VALUES (?, ?, ?, 'assistant', 'contenu', 'mock', 'm1', NULL, NULL, NULL, ?, ?)
    `).run(user.userId, 'a-uid', 'SYNCP-0001', new Date(base + 1000).toISOString(), 102);
    const insertAiConfig = sqlite.prepare(`
      INSERT INTO ai_configs (owner_id, name, provider, base_url, api_key, model, context_window, reasoning_effort,
        is_active, enabled, distribution_scope, target_user_ids_json, description, created_at, updated_at, deleted_at)
      VALUES (?, ?, 'custom', 'http://127.0.0.1:9/v1', '', 'm1', 131072, 'auto', ?, 1, 'all_users', '[]', '', ?, ?, NULL)
    `);
    insertAiConfig.run(user.userId, 'Zeta', 0, new Date(base).toISOString(), new Date(base).toISOString());
    insertAiConfig.run(user.userId, 'Alpha', 1, new Date(base).toISOString(), new Date(base).toISOString());
    sqlite.prepare('INSERT INTO cleared_readings (owner_id, chart_id, cleared_at, sync_seq) VALUES (?, ?, ?, ?)')
      .run(user.userId, 'ZZ-TOMB', new Date(base).toISOString(), 103);
    sqlite.prepare('INSERT INTO cleared_readings (owner_id, chart_id, cleared_at, sync_seq) VALUES (?, ?, ?, ?)')
      .run(user.userId, 'AA-TOMB', new Date(base).toISOString(), 104);

    const first = inst.db.sync.getPreflight(user.userId, { cursor: 0 });
    expect(SyncPreflightResponseSchema.safeParse(first).success).toBe(true);
    const entityKeys = (entity: string) => first.cloudKeys.filter((key) => key.entity === entity).map((key) => key.key);
    expect(entityKeys('readings').slice(0, 60)).toEqual(Array.from({ length: 60 }, (_, i) => `SYNCP-${String(i).padStart(4, '0')}`));
    expect(entityKeys('readings').slice(60)).toEqual(['AA-TOMB', 'ZZ-TOMB']);
    expect(entityKeys('verifications')).toEqual([...entityKeys('verifications')].sort());
    expect(entityKeys('interpretations')).toEqual(['c-uid', 'a-uid', 'b-uid']);
    expect(entityKeys('strategies')).toEqual([...entityKeys('strategies')].sort((a, b) => Number(a) - Number(b)));
    expect(entityKeys('aiConfigs')).toEqual(['Alpha', 'Zeta']);
    const cachedCount = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM readings WHERE owner_id = ? AND content_hash IS NOT NULL').get(user.userId) as { cnt: number }).cnt);
    expect(cachedCount).toBe(60);

    const row = sqlite.prepare('SELECT * FROM readings WHERE owner_id = ? AND chart_id = ?').get(user.userId, 'SYNCP-0000') as Record<string, unknown>;
    const expectedPayload = {
      chartId: String(row.chart_id),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at || row.created_at),
      deletedAt: row.deleted_at ? String(row.deleted_at) : null,
      syncSeq: Number(row.sync_seq || 0),
      mode: String(row.mode),
      method: String(row.method),
      question: String(row.question || ''),
      categoryId: String(row.category_id),
      categoryName: String(row.category_name),
      benName: String(row.ben_name || ''),
      bianName: String(row.bian_name || ''),
      ruleSummary: String(row.rule_summary || ''),
      chart: JSON.parse(String(row.chart_json))
    };
    const expectedHash = computeRecordContentHashSync('readings', expectedPayload as unknown as Record<string, unknown>);
    const summary = first.cloudKeys.find((key) => key.entity === 'readings' && key.key === 'SYNCP-0000');
    expect(summary?.contentHash).toBe(expectedHash);

    const probe = instrument(inst);
    probe.reset();
    const second = inst.db.sync.getPreflight(user.userId, { cursor: 0 });
    expect(probe.stats.sqls.some((sql) => sql.includes('chart_json'))).toBe(false);
    expect(second.cloudKeys).toEqual(first.cloudKeys);
    expect(probe.stats.count).toBeLessThanOrEqual(7);

    // Re-saving a reading invalidates the cache and updates the hash rule result.
    const saved = inst.db.readings.saveReading(user.userId, {
      chartId: 'SYNCP-0000',
      createdAt: String(row.created_at),
      mode: 'liuyao',
      method: 'coins',
      question: '更新后的问题',
      category: { id: 'general', name: '综合占问' },
      hexagrams: { ben: { fullName: '乾为天' } },
      liuyao: { diagnosis: { summary: '新摘要' } }
    } as never);
    expect(saved.chartId).toBe('SYNCP-0000');
    const hashAfterSave = sqlite.prepare('SELECT content_hash FROM readings WHERE owner_id = ? AND chart_id = ?').get(user.userId, 'SYNCP-0000') as { content_hash: string | null };
    expect(hashAfterSave.content_hash).toBeNull();
    const third = inst.db.sync.getPreflight(user.userId, { cursor: 0 });
    const updatedSummary = third.cloudKeys.find((key) => key.entity === 'readings' && key.key === 'SYNCP-0000');
    expect(updatedSummary?.contentHash).not.toBe(expectedHash);
    const rowAfter = sqlite.prepare(`
      SELECT r.*, sp.version AS strategy_version FROM readings r
      LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
      WHERE r.owner_id = ? AND r.chart_id = ?
    `).get(user.userId, 'SYNCP-0000') as Record<string, unknown>;
    const updatedHash = computeRecordContentHashSync('readings', {
      chartId: String(rowAfter.chart_id),
      createdAt: String(rowAfter.created_at),
      updatedAt: String(rowAfter.updated_at || rowAfter.created_at),
      deletedAt: rowAfter.deleted_at ? String(rowAfter.deleted_at) : null,
      syncSeq: Number(rowAfter.sync_seq || 0),
      mode: String(rowAfter.mode),
      method: String(rowAfter.method),
      question: String(rowAfter.question || ''),
      categoryId: String(rowAfter.category_id),
      categoryName: String(rowAfter.category_name),
      benName: String(rowAfter.ben_name || ''),
      bianName: String(rowAfter.bian_name || ''),
      ruleSummary: String(rowAfter.rule_summary || ''),
      ...(rowAfter.strategy_version !== null && rowAfter.strategy_version !== undefined
        ? { strategyVersion: Number(rowAfter.strategy_version) }
        : {}),
      chart: JSON.parse(String(rowAfter.chart_json))
    } as unknown as Record<string, unknown>);
    expect(updatedSummary?.contentHash).toBe(updatedHash);
  });

  it('converges pushPull SQL queries to a batched constant independent of batch size', async () => {
    const runBatch = async (username: string, itemCount: number) => {
      const inst = spawnApp();
      const user = await registerUser(inst.app, username);
      const now = new Date().toISOString();
      const readings = Array.from({ length: itemCount }, (_, i) => ({
        chartId: `PB-${username}-${i}`,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        mode: 'liuyao' as const,
        method: 'coins' as const,
        question: `批量推送 ${i}`,
        categoryId: 'general' as const,
        categoryName: '综合占问',
        benName: '乾为天',
        bianName: '',
        ruleSummary: '',
        strategyVersion: 1,
        chart: { chartId: `PB-${username}-${i}`, mode: 'liuyao' }
      }));
      const verifications = readings.slice(0, Math.ceil(itemCount / 2)).map((r) => ({
        chartId: r.chartId,
        outcome: 'accurate' as const,
        accuracyScore: 5,
        timingMatch: 'exact' as const,
        actualEvent: '应验',
        feedbackTags: ['用神准确'],
        userNotes: '',
        createdAt: now,
        updatedAt: now,
        deletedAt: null
      }));
      const interpretations = readings.slice(0, Math.ceil(itemCount / 2)).map((r, i) => ({
        clientUid: `pb-${username}-uid-${i}`,
        chartId: r.chartId,
        role: 'assistant' as const,
        content: `解读 ${i}`,
        providerName: 'mock',
        model: 'm1',
        strategyVersion: 1,
        promptSnapshot: null,
        usage: null,
        createdAt: now
      }));
      const probe = instrument(inst);
      probe.reset();
      const res = inst.db.sync.pushPull(user.userId, {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'batch-perf',
        includeAiKeys: false,
        changes: { readings, verifications, interpretations, strategies: [], aiConfigs: [] },
        tombstones: [],
        conflictDecisions: []
      });
      const queries = probe.stats.count;
      expect(res.report.byEntity.readings.accepted).toBe(itemCount);
      expect(res.report.byEntity.verifications.accepted).toBe(verifications.length);
      expect(res.report.byEntity.interpretations.accepted).toBe(interpretations.length);
      return { queries, inst, userId: user.userId };
    };

    const small = await runBatch('pbsmall', 6);
    const large = await runBatch('pblarge', 36);
    expect(large.queries).toBeLessThanOrEqual(70);
    expect(large.queries - small.queries).toBeLessThanOrEqual(8);
    const stored = Number((large.inst.db.client.sqlite.prepare('SELECT COUNT(*) AS cnt FROM readings WHERE owner_id = ?').get(large.userId) as { cnt: number }).cnt);
    expect(stored).toBe(36);
  });
});

describe('Batch 2 server perf: SS-17 last_seen_at throttling and static bypass', () => {
  it('skips auth DB work on static requests and throttles session/access-pass last_seen_at writes', async () => {
    const inst = spawnApp();
    const admin = await login(inst.app, 'perfadmin', ADMIN_PASSWORD);
    const sqlite = inst.db.client.sqlite;
    const old = new Date(Date.now() - 120_000).toISOString();
    sqlite.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(old, hashToken(admin.token));
    const probe = instrument(inst);

    probe.reset();
    for (let i = 0; i < 10; i += 1) {
      await inst.app.request('/assets/app.js', { headers: { Cookie: `yijing_session=${admin.token}` } });
    }
    expect(probe.stats.count).toBe(0);
    expect(probe.stats.sqls.some((sql) => /sessions|last_seen_at/.test(sql))).toBe(false);

    probe.reset();
    const me1 = await reqJson(inst.app, '/api/v1/auth/me', { headers: { Cookie: `yijing_session=${admin.token}` } });
    expect(me1.status).toBe(200);
    expect(probe.stats.sqls.filter((sql) => /UPDATE sessions SET last_seen_at/.test(sql)).length).toBe(1);
    const refreshed = (sqlite.prepare('SELECT last_seen_at FROM sessions WHERE token_hash = ?').get(hashToken(admin.token)) as { last_seen_at: string }).last_seen_at;
    expect(refreshed > old).toBe(true);

    probe.reset();
    const me2 = await reqJson(inst.app, '/api/v1/auth/me', { headers: { Cookie: `yijing_session=${admin.token}` } });
    expect(me2.status).toBe(200);
    expect(probe.stats.sqls.filter((sql) => /UPDATE sessions SET last_seen_at/.test(sql)).length).toBe(0);

    // Access-code session throttle.
    const { token: passToken, tokenHash } = generateSessionToken();
    const now = new Date().toISOString();
    sqlite.prepare(`
      INSERT INTO access_codes (id, code, created_by, max_uses, used_count, session_hours, note, status, expires_at, created_at, updated_at)
      VALUES ('perf_ac_pass', 'PERF-PASS', ?, 5, 1, 24, '', 'active', ?, ?, ?)
    `).run(admin.userId, new Date(Date.now() + 86400000).toISOString(), now, now);
    sqlite.prepare(`
      INSERT INTO access_code_sessions (token_hash, id, access_code_id, code, ip, user_agent, last_seen_at, expires_at, created_at)
      VALUES (?, 'acs_perf', 'perf_ac_pass', 'PERF-PASS', '127.0.0.1', '', ?, ?, ?)
    `).run(tokenHash, old, new Date(Date.now() + 86400000).toISOString(), old);
    probe.reset();
    const pass1 = inst.db.auth.getAccessCodeSession(passToken);
    expect(pass1?.lastSeenAt && pass1.lastSeenAt > old).toBe(true);
    expect(probe.stats.sqls.filter((sql) => /UPDATE access_code_sessions SET last_seen_at/.test(sql)).length).toBe(1);
    probe.reset();
    const pass2 = inst.db.auth.getAccessCodeSession(passToken);
    expect(pass2?.id).toBe('acs_perf');
    expect(probe.stats.sqls.filter((sql) => /UPDATE access_code_sessions SET last_seen_at/.test(sql)).length).toBe(0);
  });
});

describe('Batch 2 server perf: SS-12 non-stream AbortSignal propagation', () => {
  it('passes client abort signal to non-stream interpret and avoids persisting after disconnect', async () => {
    let capturedSignal: AbortSignal | undefined;
    const transport: HttpTransport = {
      async request(opts) {
        capturedSignal = opts.signal;
        return await new Promise<never>((_, reject) => {
          const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (opts.signal?.aborted) {
            fail();
            return;
          }
          opts.signal?.addEventListener('abort', fail, { once: true });
        });
      },
      async stream() {
        throw new Error('unused');
      }
    };
    const inst = spawnApp({ aiTransport: transport });
    const user = await registerUser(inst.app, 'abortnonstream');
    const config = await reqJson(inst.app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        name: 'Abort Test',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'sk-abrt-test-1234567890',
        model: 'm1',
        isActive: true
      })
    });
    expect(config.status, JSON.stringify(config.body)).toBe(200);
    const cast = await reqJson(inst.app, '/api/v1/readings', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'abort-nonstream-seed', question: '非流式中止测试' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);

    const server = serve({ fetch: inst.app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await new Promise<void>((resolveListen) => server.once('listening', () => resolveListen()));
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const controller = new AbortController();
      const requestPromise = fetch(`http://127.0.0.1:${port}/api/v1/ai/interpret`, {
        method: 'POST',
        headers: { ...user.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ chartId, stream: false }),
        signal: controller.signal
      }).catch(() => undefined);
      for (let i = 0; i < 80 && !capturedSignal; i += 1) {
        await new Promise<void>((resolveWait) => setTimeout(resolveWait, 10));
      }
      expect(capturedSignal).toBeDefined();
      expect(capturedSignal!.aborted).toBe(false);
      controller.abort();
      await requestPromise;
      for (let i = 0; i < 40; i += 1) {
        if (capturedSignal!.aborted) break;
        await new Promise<void>((resolveWait) => setTimeout(resolveWait, 10));
      }
      expect(capturedSignal!.aborted).toBe(true);
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 60));
      const assistantCount = Number((inst.db.client.sqlite.prepare(
        "SELECT COUNT(*) AS cnt FROM ai_interpretations WHERE owner_id = ? AND role = 'assistant'"
      ).get(user.userId) as { cnt: number }).cnt);
      expect(assistantCount).toBe(0);
      const usageRows = inst.db.client.sqlite.prepare(
        "SELECT status, is_managed FROM ai_usage_logs WHERE user_id = ? ORDER BY id DESC LIMIT 1"
      ).all(user.userId) as Array<{ status: string; is_managed: number }>;
      // Personal config aborted call is tracked as aborted (not erroneous persisted reply).
      expect(usageRows.length === 0 || usageRows[0]!.status === 'aborted').toBe(true);
    } finally {
      if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });

  it('forwards signals to test/models probes and aborts strategy optimization before saving a run', async () => {
    let capturedSignal: AbortSignal | undefined;
    let mode: 'resolve' | 'waitAbort' = 'resolve';
    const transport: HttpTransport = {
      async request(opts) {
        capturedSignal = opts.signal;
        if (mode === 'resolve') {
          const body = JSON.stringify({
            model: 'mock',
            choices: [{ message: { content: 'OK' } }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
          });
          return {
            status: 200,
            ok: true,
            headers: { 'content-type': 'application/json' },
            text: async () => body,
            json: async <T = unknown>() => JSON.parse(body) as T
          };
        }
        return await new Promise<never>((_, reject) => {
          const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (opts.signal?.aborted) {
            fail();
            return;
          }
          opts.signal?.addEventListener('abort', fail, { once: true });
        });
      },
      async stream() {
        throw new Error('unused');
      }
    };
    const inst = spawnApp({ aiTransport: transport });
    const user = await registerUser(inst.app, 'abortprobe');
    const probeRes = await reqJson(inst.app, '/api/v1/ai/test', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'sk-probe-test-1234567890',
        model: 'm1'
      })
    });
    expect(probeRes.status, JSON.stringify(probeRes.body)).toBe(200);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    capturedSignal = undefined;
    const modelsRes = await reqJson(inst.app, '/api/v1/ai/models', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-probe-test-1234567890' })
    });
    expect(modelsRes.status, JSON.stringify(modelsRes.body)).toBe(200);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);

    // Prepare verified case + active personal config for strategy optimization.
    const config = await reqJson(inst.app, '/api/v1/ai/configs', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({
        name: 'Optimize Abort',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'sk-probe-test-1234567890',
        model: 'm1',
        isActive: true
      })
    });
    expect(config.status).toBe(200);
    const cast = await reqJson(inst.app, '/api/v1/readings', {
      method: 'POST',
      headers: user.headers,
      body: JSON.stringify({ mode: 'liuyao', method: 'coins', seed: 'abort-optimize-seed', question: '优化中止测试' })
    });
    const chartId = String((cast.body.chart as Record<string, unknown>).chartId);
    const ver = await reqJson(inst.app, `/api/v1/readings/${chartId}/verification`, {
      method: 'PUT',
      headers: user.headers,
      body: JSON.stringify({ outcome: 'accurate', accuracyScore: 5, timingMatch: 'exact', feedbackTags: ['用神准确'], actualEvent: '应验' })
    });
    expect(ver.status).toBe(200);

    mode = 'waitAbort';
    capturedSignal = undefined;
    const server = serve({ fetch: inst.app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await new Promise<void>((resolveListen) => server.once('listening', () => resolveListen()));
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const controller = new AbortController();
      const requestPromise = fetch(`http://127.0.0.1:${port}/api/v1/strategies/optimize`, {
        method: 'POST',
        headers: { ...user.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferAi: true, apply: false, triggerType: 'manual' }),
        signal: controller.signal
      }).catch(() => undefined);
      for (let i = 0; i < 80 && !capturedSignal; i += 1) {
        await new Promise<void>((resolveWait) => setTimeout(resolveWait, 10));
      }
      expect(capturedSignal).toBeDefined();
      controller.abort();
      await requestPromise;
      for (let i = 0; i < 40; i += 1) {
        if (capturedSignal!.aborted) break;
        await new Promise<void>((resolveWait) => setTimeout(resolveWait, 10));
      }
      expect(capturedSignal!.aborted).toBe(true);
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 60));
      const runCount = Number((inst.db.client.sqlite.prepare(
        "SELECT COUNT(*) AS cnt FROM optimization_runs WHERE owner_id = ? AND scope_type = 'self'"
      ).get(user.userId) as { cnt: number }).cnt);
      expect(runCount).toBe(0);
    } finally {
      if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});
