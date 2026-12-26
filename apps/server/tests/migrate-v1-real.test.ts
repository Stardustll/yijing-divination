import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createServerApp } from '../src/app.js';
import { V2_SCHEMA_VERSION } from '../src/db/migrate-v1.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Automatic Zero-CLI v1.4.3 Schema v5 -> v2.0 Lossless Migrator (Real Legacy DB)', () => {
  it('automatically backs up a real v1.4.3 DB, migrates all tables losslessly, preserves AES-256-GCM vault keys, and assigns monotonic sync_seq', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'yijing-v1-migrate-'));
    tempDirs.push(workDir);
    const legacyDbPath = join(workDir, 'yijing.db');
    const sharedMasterKey = 'legacy-v1-4-3-master-vault-key-9876543210';

    // 1. Dynamically import REAL legacy v1.4.3 database & core divination engine!
    const prevKey = process.env.YIJING_MASTER_KEY;
    const prevAdminPwd = process.env.YIJING_ADMIN_PASSWORD;
    process.env.YIJING_MASTER_KEY = sharedMasterKey;
    process.env.YIJING_ADMIN_PASSWORD = 'LegacyAdminPassword123!';

    let legacyUserId = '';
    let legacyChartId = '';
    let legacyReadingCount = 0;
    const secretApiKey = 'sk-legacy-deepseek-vault-secret-2026';

    try {
      const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
      const legacyDbModuleUrl = pathToFileURL(join(repoRoot, 'src', 'db', 'database.mjs')).href;
      const legacyDivineModuleUrl = pathToFileURL(join(repoRoot, 'src', 'core', 'divine.mjs')).href;
      const { createDatabase } = (await import(legacyDbModuleUrl)) as {
        createDatabase: (dbPath: string, opts?: Record<string, unknown>) => Record<string, (...args: unknown[]) => unknown>;
      };
      const { divine } = (await import(legacyDivineModuleUrl)) as {
        divine: (opts: Record<string, unknown>) => Record<string, unknown>;
      };

      const legacyDb = createDatabase(legacyDbPath, { keyring: true });
      const adminInit = legacyDb.ensureDefaultAdmin() as { admin: { id: string } };
      expect(adminInit.admin.id).toBeTruthy();

      const reg = legacyDb.registerUserWithPolicy({
        username: 'legacyuser',
        email: 'legacy@example.com',
        displayName: '旧版易友',
        password: 'LegacyUserPass123'
      }) as { user: { id: string } };
      legacyUserId = reg.user.id;

      // Populate readings, verifications, interpretations, encrypted AI config, announcements, access codes
      const chart1 = divine({ mode: 'liuyao', method: 'coins', seed: 'v1-case-1', question: '旧库六爻卦例', datetime: '2026-04-06T09:00:00+08:00' });
      const chart2 = divine({ mode: 'meihua', method: 'numbers', numbers: [7, 4], question: '旧库梅花卦例', datetime: '2026-04-06T09:30:00+08:00' });
      legacyChartId = String(chart1.chartId);

      legacyDb.saveReading(chart1, null, legacyUserId);
      legacyDb.saveReading(chart2, null, legacyUserId);
      legacyReadingCount = 2;

      legacyDb.upsertVerification(
        legacyChartId,
        { outcome: 'accurate', accuracyScore: 5, timingMatch: 'exact', actualEvent: '准时应验', feedbackTags: ['用神准确'], userNotes: 'v1.4.3 复盘' },
        legacyUserId
      );
      legacyDb.saveInterpretation({
        chartId: legacyChartId,
        role: 'assistant',
        content: 'v1.4.3 原生 AI 解卦内容',
        providerName: 'deepseek',
        model: 'deepseek-v4-pro',
        ownerId: legacyUserId
      });

      const scoped = legacyDb.forOwner(legacyUserId) as Record<string, (...args: unknown[]) => unknown>;
      scoped.upsertAiConfig({
        name: 'Legacy Encrypted DeepSeek',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: secretApiKey,
        model: 'deepseek-v4-pro',
        isActive: true
      });

      legacyDb.createAnnouncementAdmin(
        { title: 'v1.4.3 历史公告', content: '保留全部历史公告', level: 'info', audience: 'all' },
        { actorId: adminInit.admin.id, actorName: '系统管理员' }
      );
      legacyDb.createAccessCodes({ createdBy: adminInit.admin.id, count: 1, maxUses: 5, note: '旧版访问码' });
      legacyDb.setSyncState({
        remoteUrl: 'https://sync.legacy.test',
        user: { id: legacyUserId, username: 'legacyuser' },
        authToken: 'legacy-sync-bearer-token-abcdef123456',
        claimLocalData: true
      });

      legacyDb.close();
    } finally {
      if (prevKey === undefined) delete process.env.YIJING_MASTER_KEY;
      else process.env.YIJING_MASTER_KEY = prevKey;
      if (prevAdminPwd === undefined) delete process.env.YIJING_ADMIN_PASSWORD;
      else process.env.YIJING_ADMIN_PASSWORD = prevAdminPwd;
    }

    // 2. Boot v2 Server directly against the REAL legacy v1.4.3 database (ZERO CLI!)
    const v2 = createServerApp({
      dbPath: legacyDbPath,
      keyring: true,
      masterKey: sharedMasterKey,
      rateLimit: false
    });

    try {
      // Automatic migration executed & timestamped backup created on disk!
      expect(v2.db.client.v1Migration.migrated).toBe(true);
      expect(v2.db.client.v1Migration.fromUserVersion).toBe(5);
      expect(v2.db.client.v1Migration.toUserVersion).toBe(V2_SCHEMA_VERSION);
      expect(v2.db.client.v1Migration.backupPath).toBeTruthy();
      expect(existsSync(v2.db.client.v1Migration.backupPath!)).toBe(true);
      expect(readdirSync(workDir).some((f) => f.includes('.v1.backup.'))).toBe(true);
      expect(v2.db.client.v1Migration.syncSeqAssigned).toBeGreaterThan(0);

      // PRAGMA user_version upgraded to 200
      const ver = (v2.db.client.sqlite.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      expect(ver).toBe(V2_SCHEMA_VERSION);

      // Legacy user logs in seamlessly on v2 with original scrypt password!
      const loginRes = await v2.app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: 'legacyuser', password: 'LegacyUserPass123' })
      });
      expect(loginRes.status).toBe(200);
      const loginJson = (await loginRes.json()) as { token: string; user: { id: string; displayName: string } };
      expect(loginJson.user.id).toBe(legacyUserId);
      expect(loginJson.user.displayName).toBe('旧版易友');
      const userHeaders = { Authorization: `Bearer ${loginJson.token}` };

      // Zero data loss across readings, verification, interpretation, announcements, access codes
      const listRes = await v2.app.request('/api/v1/readings', { headers: userHeaders });
      const listJson = (await listRes.json()) as { total: number };
      expect(listJson.total).toBe(legacyReadingCount);

      const detailRes = await v2.app.request(`/api/v1/readings/${legacyChartId}`, { headers: userHeaders });
      const detailJson = (await detailRes.json()) as {
        verification: { outcome: string; actualEvent: string };
        interpretations: Array<{ content: string }>;
      };
      expect(detailJson.verification.outcome).toBe('accurate');
      expect(detailJson.verification.actualEvent).toBe('准时应验');
      expect(detailJson.interpretations[0]?.content).toBe('v1.4.3 原生 AI 解卦内容');

      // AES-256-GCM encrypted API key AND sync_state.auth_token decrypt identically to original plaintext!
      const runtimeCfg = v2.db.ai.resolveActiveRuntimeConfig(legacyUserId, 'user');
      expect(runtimeCfg).not.toBeNull();
      expect(runtimeCfg?.name).toBe('Legacy Encrypted DeepSeek');
      expect(runtimeCfg?.apiKey).toBe(secretApiKey);

      const syncRow = v2.db.client.sqlite.prepare('SELECT auth_token FROM sync_state WHERE id = 1').get() as { auth_token: string };
      expect(syncRow.auth_token.startsWith('enc:v1:')).toBe(true);
      expect(v2.db.client.decrypt(syncRow.auth_token)).toBe('legacy-sync-bearer-token-abcdef123456');

      // Monotonic sync_seq assigned -> Sync v3 preflight returns serverCursor > 0 with all entities
      const preRes = await v2.app.request('/api/v1/sync/preflight', { headers: userHeaders });
      const preJson = (await preRes.json()) as { serverCursor: number; cloudKeys: Array<{ entity: string; syncSeq: number }> };
      expect(preJson.serverCursor).toBeGreaterThan(0);
      expect(preJson.cloudKeys.every((k) => k.syncSeq > 0)).toBe(true);

      // Announcements preserved
      const annRes = await v2.app.request('/api/v1/system/announcements');
      const annJson = (await annRes.json()) as { items: Array<{ title: string }> };
      expect(annJson.items.some((a) => a.title === 'v1.4.3 历史公告')).toBe(true);

      // 3. Also verify Workspace 5 explicit-confirm import of the v1.4.3 backup DB into a fresh v2 server!
      const freshV2 = createServerApp({
        dbPath: ':memory:',
        keyring: false,
        masterKey: sharedMasterKey,
        adminUsername: 'freshadmin',
        adminPassword: 'FreshAdminPassword123!',
        rateLimit: false
      });
      try {
        const freshLogin = await freshV2.app.request('/api/v1/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: 'freshadmin', password: 'FreshAdminPassword123!' })
        });
        const freshToken = ((await freshLogin.json()) as { token: string }).token;
        const importRes = await freshV2.app.request('/api/v1/admin/system-data/import-legacy-v1', {
          method: 'POST',
          headers: { Authorization: `Bearer ${freshToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            confirm: 'IMPORT_LEGACY_V1_CONFIRMED',
            sourceType: 'sqlite_v1_4_3',
            sourcePath: v2.db.client.v1Migration.backupPath,
            dryRun: false
          })
        });
        expect(importRes.status).toBe(200);
        const importJson = (await importRes.json()) as { readings: number; users: number; aiConfigs: number };
        expect(importJson.readings).toBe(2);
        expect(importJson.users).toBeGreaterThanOrEqual(2);
        expect(importJson.aiConfigs).toBeGreaterThanOrEqual(1);
      } finally {
        freshV2.close();
      }
    } finally {
      v2.close();
    }
  });
});
