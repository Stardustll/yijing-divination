import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createServerApp } from '../src/app.js';
import { V2_SCHEMA_VERSION } from '../src/db/migrate-v1.js';

interface LegacyDbFixtureMeta {
  sourceVersion: string;
  schemaVersion: number;
  legacyUserId: string;
  legacyChartId: string;
  legacyReadingCount: number;
  secretApiKey: string;
  sharedMasterKey: string;
}

const fixturesDir = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixtureDbPath = join(fixturesDir, 'legacy-v1.4.3.db');
const fixtureMeta = JSON.parse(
  readFileSync(join(fixturesDir, 'legacy-v1.4.3.meta.json'), 'utf8')
) as LegacyDbFixtureMeta;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Automatic Zero-CLI v1.4.3 Schema v5 -> v2.0 Lossless Migrator (Real Legacy DB Fixture)', () => {
  it('automatically backs up a real v1.4.3 DB, migrates all tables losslessly, preserves AES-256-GCM vault keys, and assigns monotonic sync_seq', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'yijing-v1-migrate-'));
    tempDirs.push(workDir);
    const legacyDbPath = join(workDir, 'yijing.db');
    copyFileSync(fixtureDbPath, legacyDbPath);

    const { legacyUserId, legacyChartId, legacyReadingCount, secretApiKey, sharedMasterKey } = fixtureMeta;

    // 1. Boot v2 Server directly against the REAL immutable v1.4.3 Schema v5 SQLite fixture (ZERO CLI!)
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

      // 2. Also verify Workspace 5 explicit-confirm import of the v1.4.3 backup DB into a fresh v2 server!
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
            payload: { sourceMasterKey: sharedMasterKey },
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
