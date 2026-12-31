import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { HttpResponse as CapHttpResponse } from '@capacitor/core';
import { Directory } from '@capacitor/filesystem';
import { Style } from '@capacitor/status-bar';
import { render, waitFor } from '@testing-library/react';
import type {
  AiSseEvent,
  SyncPreflightRequest,
  SyncPushPullRequest
} from '@yijing/contracts';
import { divine } from '@yijing/core';
import type { SqlExecutor, SqlParam } from '@yijing/sync';
import { describe, expect, it, vi } from 'vitest';
import { MobileApp, syncStatusBarTheme } from '../src/App';
import { createMobileHost } from '../src/host/mobileHost';
import { exportMobileArchiveFile, importMobileArchiveFile } from '../src/native/fileBridge';
import { createMobileFetch, type CapacitorHttpLike } from '../src/native/nativeHttp';
import {
  createMobileSecureVault,
  type NativeKeystorePlugin,
  type PreferencesPluginLike
} from '../src/native/secureVault';
import {
  CapacitorSqlExecutor,
  createMobileRepository,
  type CapacitorSqliteHandle
} from '../src/native/sqliteExecutor';

/**
 * Create a real Node 22 `node:sqlite` in-memory `SqlExecutor` for integration tests.
 */
function createNodeSqliteExecutor(): SqlExecutor & { close(): void } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  let txDepth = 0;

  return {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      const stmt = db.prepare(sql);
      return stmt.all(...params) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      if (params.length === 0 && /^\s*(?:CREATE|PRAGMA|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) {
        db.exec(sql);
        return { changes: 0 };
      }
      const stmt = db.prepare(sql);
      const res = stmt.run(...params);
      return {
        changes: Number(res.changes ?? 0),
        lastInsertRowid: res.lastInsertRowid
      };
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      const outer = txDepth === 0;
      txDepth += 1;
      if (outer) db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        if (outer) db.exec('COMMIT');
        return result;
      } catch (err) {
        if (outer) db.exec('ROLLBACK');
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
    close() {
      db.close();
    }
  };
}

/**
 * Build an in-memory WebDAV server exposed through the `CapacitorHttpLike` interface.
 */
function createMockWebDavCapacitorHttp(): {
  http: CapacitorHttpLike;
  requests: Array<{ method: string; url: string }>;
} {
  const files = new Map<string, { body: string; etag: string }>();
  const requests: Array<{ method: string; url: string }> = [];
  let etagCounter = 1;

  const getHeader = (headers: Record<string, string> | undefined, name: string): string | undefined => {
    if (!headers) return undefined;
    const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === name.toLowerCase());
    return hit?.[1];
  };

  const http: CapacitorHttpLike = {
    async request(options): Promise<CapHttpResponse> {
      const method = (options.method ?? 'GET').toUpperCase();
      const parsed = new URL(options.url);
      const path = decodeURIComponent(parsed.pathname);
      requests.push({ method, url: options.url });

      if (method === 'MKCOL') {
        return { status: 201, headers: {}, data: '', url: options.url };
      }
      if (method === 'GET') {
        const item = files.get(path);
        if (!item) return { status: 404, headers: {}, data: '', url: options.url };
        return {
          status: 200,
          headers: { etag: item.etag, 'content-type': 'application/json' },
          data: item.body,
          url: options.url
        };
      }
      if (method === 'PUT') {
        const existing = files.get(path);
        const ifNoneMatch = getHeader(options.headers, 'If-None-Match');
        const ifMatch = getHeader(options.headers, 'If-Match');
        if (ifNoneMatch === '*' && existing) {
          return { status: 412, headers: {}, data: 'Precondition Failed', url: options.url };
        }
        if (ifMatch && existing && existing.etag !== ifMatch) {
          return { status: 412, headers: {}, data: 'Precondition Failed', url: options.url };
        }
        const etag = `"etag-${etagCounter++}"`;
        const body = typeof options.data === 'string' ? options.data : JSON.stringify(options.data ?? '');
        files.set(path, { body, etag });
        return { status: 201, headers: { etag }, data: '', url: options.url };
      }
      if (method === 'DELETE') {
        files.delete(path);
        return { status: 204, headers: {}, data: '', url: options.url };
      }
      if (method === 'PROPFIND') {
        const prefix = path.endsWith('/') ? path : `${path}/`;
        const entries = [...files.entries()].filter(([k]) => k.startsWith(prefix));
        const xml = `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${entries
          .map(
            ([k, v]) =>
              `<d:response><d:href>${k}</d:href><d:propstat><d:prop><d:getetag>${v.etag}</d:getetag><d:getcontentlength>${v.body.length}</d:getcontentlength></d:prop></d:propstat></d:response>`
          )
          .join('')}</d:multistatus>`;
        return {
          status: 207,
          headers: { 'content-type': 'application/xml' },
          data: xml,
          url: options.url
        };
      }
      return { status: 405, headers: {}, data: '', url: options.url };
    }
  };

  return { http, requests };
}

describe('@yijing/mobile host, sync, native bridges, and build verification', () => {
  it('runs full local-first CRUD, analytics, strategy optimization, and vault-protected AI configs on real node:sqlite', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const host = createMobileHost({ sqlExecutor, vault, nativeHttp: false });

    expect(host.platform).toBe('mobile');
    expect(host.storageBackend).toBe('sqlite');

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'mobile-sqlite-seed-1',
      question: '移动端 SQLite 离线排盘与持久化验证'
    });

    const saved = await host.storage.saveReading(chart);
    expect(saved.chartId).toBe(chart.chartId);

    const listed = await host.storage.listReadings({ mode: 'liuyao', search: 'SQLite' });
    expect(listed.total).toBe(1);
    expect(listed.items[0].chartId).toBe(chart.chartId);

    const ver = await host.storage.upsertVerification(chart.chartId, {
      outcome: 'inaccurate',
      accuracyScore: 2,
      timingMatch: 'late',
      actualEvent: '实际延后兑现',
      feedbackTags: ['忽视空破', '应期偏晚'],
      userNotes: '需强化旬空核验'
    });
    expect(ver.outcome).toBe('inaccurate');

    const analytics = await host.storage.getAnalytics();
    expect(analytics.verifiedCount).toBe(1);
    expect(analytics.timingDistribution.late).toBe(1);

    // Strategy save, statistical optimizer, and rollback
    const v2 = await host.storage.saveStrategy({
      name: '移动端微调 v2',
      patch: { liuyaoWeights: { monthWeight: 1.3 } },
      recordProposal: false
    });
    expect(v2.version).toBe(2);
    expect(v2.config.liuyaoWeights.monthWeight).toBe(1.3);

    const optRun = await host.storage.runOptimization({
      triggerType: 'manual',
      apply: true,
      preferAi: false,
      focusNote: '移动端验卦校准'
    });
    expect(optRun.analyzerMode).toBe('statistical');
    expect(optRun.sampleCount).toBe(1);
    expect(optRun.status).toBe('applied');

    const rolled = await host.storage.activateStrategy(1);
    expect(rolled.version).toBe(1);

    // Vault-backed AI config masking
    const aiCfg = await host.storage.upsertAiConfig({
      name: 'DeepSeek 移动主力',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-mobile-secret-key-987654',
      model: 'deepseek-flash',
      isActive: false
    });
    expect(aiCfg.hasApiKey).toBe(true);
    expect(aiCfg.apiKey).not.toContain('987654');
    expect(await vault.get('ai.apiKey.DeepSeek 移动主力')).toBe('sk-mobile-secret-key-987654');

    const status = await host.storage.getAiStatus();
    expect(status).toMatchObject({
      configured: true,
      provider: 'deepseek',
      model: 'deepseek-flash',
      name: 'DeepSeek 移动主力'
    });

    await host.storage.deleteAiConfig(aiCfg.id);
    expect(await vault.get('ai.apiKey.DeepSeek 移动主力')).toBeNull();

    // Soft delete reading
    await host.storage.deleteReading(chart.chartId);
    expect((await host.storage.listReadings()).total).toBe(0);

    sqlExecutor.close();
  });

  it('enforces HTTPS guard with loopback/LAN dev exception and persists server URL across reloads', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const host = createMobileHost({ sqlExecutor, vault, nativeHttp: false });

    await expect(host.syncBridge.setServerUrl('http://public.yijing.app')).rejects.toThrow(/HTTPS/);
    await expect(host.syncBridge.setServerUrl('https://user:pass@yijing.app')).rejects.toThrow();
    await expect(host.syncBridge.setServerUrl('http://169.254.169.254')).rejects.toThrow();

    const lanStatus = await host.syncBridge.setServerUrl('http://192.168.1.50:3000/');
    expect(lanStatus.serverUrl).toBe('http://192.168.1.50:3000');
    expect(lanStatus.mode).toBe('server');

    const loopbackStatus = await host.syncBridge.setServerUrl('http://127.0.0.1:8787/');
    expect(loopbackStatus.serverUrl).toBe('http://127.0.0.1:8787');

    const httpsStatus = await host.syncBridge.setServerUrl('https://cloud.yijing.example/');
    expect(httpsStatus.serverUrl).toBe('https://cloud.yijing.example');

    // Reload a fresh host using the same SQLite + Vault
    const reloaded = createMobileHost({ sqlExecutor, vault, nativeHttp: false });
    const restoredStatus = await reloaded.syncBridge.getStatus();
    expect(restoredStatus.serverUrl).toBe('https://cloud.yijing.example');
    expect(reloaded.apiClient.isOnline()).toBe(true);

    // Clear server URL back to offline mode
    const offlineStatus = await reloaded.syncBridge.setServerUrl(null);
    expect(offlineStatus.mode).toBe('offline');
    expect(offlineStatus.serverUrl).toBeNull();
    expect(await vault.get('sync.serverUrl')).toBeNull();

    sqlExecutor.close();
  });

  it('executes Sync v3 preflight + push-pull and all 5 symmetric admin workspaces via CapacitorHttp', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const calledPaths: string[] = [];

    const remoteChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [3, 5],
      seed: 'remote-server-chart',
      question: '云端服务端下发梅花盘'
    });
    const serverTime = new Date().toISOString();

    const mockCapHttp: CapacitorHttpLike = {
      async request(options): Promise<CapHttpResponse> {
        const parsed = new URL(options.url);
        const path = `${options.method?.toUpperCase() ?? 'GET'} ${parsed.pathname}`;
        calledPaths.push(path);
        const auth = options.headers?.Authorization ?? options.headers?.authorization ?? '';

        if (path === 'POST /api/v1/auth/login') {
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            data: JSON.stringify({ ok: true, token: 'tok-admin-mobile-123' }),
            url: options.url
          };
        }
        if (path === 'GET /api/v1/auth/me') {
          expect(auth).toBe('Bearer tok-admin-mobile-123');
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            data: JSON.stringify({
              ok: true,
              user: {
                id: 'u-admin',
                username: 'admin',
                email: 'admin@yijing.local',
                displayName: '掌坛管理员',
                role: 'admin',
                status: 'active',
                bio: '',
                avatarUrl: 'preset:taiji',
                invitedBy: null,
                inviterName: null,
                inviteCode: null,
                registerNote: '',
                reviewedBy: null,
                reviewerName: null,
                reviewedAt: null,
                reviewNote: '',
                lastLoginAt: serverTime,
                loginCount: 3,
                createdAt: serverTime,
                updatedAt: serverTime
              },
              accessPass: null,
              policy: {
                registrationMode: 'open',
                allowUserInvite: true,
                userInviteQuota: 5,
                userInviteAutoApprove: true,
                requireEmailOnRegister: false,
                requireReasonOnApproval: false,
                requireLoginToAccess: false,
                allowAccessCode: true,
                accessCodeSessionHours: 24
              }
            }),
            url: options.url
          };
        }
        if (path === 'GET /api/v1/system/announcements') {
          return { status: 200, headers: {}, data: JSON.stringify({ ok: true, items: [] }), url: options.url };
        }
        if (path === 'POST /api/v1/sync/preflight') {
          const body = JSON.parse(String(options.data)) as SyncPreflightRequest;
          expect(body.protocolVersion).toBe(3);
          return {
            status: 200,
            headers: {},
            data: JSON.stringify({
              ok: true,
              protocolVersion: 3,
              serverCursor: 7,
              serverTime,
              toPushCount: body.localKeys.length,
              toPullCount: 1,
              conflicts: [],
              cloudKeys: []
            }),
            url: options.url
          };
        }
        if (path === 'POST /api/v1/sync/push-pull') {
          const body = JSON.parse(String(options.data)) as SyncPushPullRequest;
          expect(body.changes.readings).toHaveLength(1);
          return {
            status: 200,
            headers: {},
            data: JSON.stringify({
              ok: true,
              protocolVersion: 3,
              nextCursor: 8,
              serverTime,
              changes: {
                readings: [
                  {
                    chartId: remoteChart.chartId,
                    createdAt: serverTime,
                    updatedAt: serverTime,
                    deletedAt: null,
                    mode: remoteChart.mode,
                    method: remoteChart.method,
                    question: remoteChart.question,
                    categoryId: 'general',
                    categoryName: remoteChart.category.name,
                    benName: remoteChart.hexagrams.ben.fullName,
                    bianName: remoteChart.hexagrams.bian?.fullName ?? '',
                    ruleSummary: remoteChart.meihua!.diagnosis.summary,
                    strategyVersion: 1,
                    chart: remoteChart
                  }
                ],
                verifications: [],
                interpretations: [],
                strategies: [],
                aiConfigs: []
              },
              tombstones: [],
              report: {
                pushed: 1,
                pulled: 1,
                merged: 2,
                conflictCount: 0,
                unchangedCount: 0,
                idempotent: false,
                byEntity: {
                  readings: { accepted: 1, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 1 },
                  verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
                  interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
                  strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
                  aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
                }
              },
              strategyDeployment: null
            }),
            url: options.url
          };
        }

        // 5 Consolidated Admin Workspaces
        expect(auth).toBe('Bearer tok-admin-mobile-123');
        if (path === 'GET /api/v1/admin/system-data/overview') {
          return { status: 200, headers: {}, data: JSON.stringify({ ok: true, overview: { activeUsersCount: 4 } }), url: options.url };
        }
        if (path === 'GET /api/v1/admin/users-access/users') {
          return { status: 200, headers: {}, data: JSON.stringify({ ok: true, items: [], total: 0 }), url: options.url };
        }
        if (path === 'GET /api/v1/admin/managed-ai/configs') {
          return { status: 200, headers: {}, data: JSON.stringify({ ok: true, items: [] }), url: options.url };
        }
        if (path === 'POST /api/v1/admin/strategy-cohort/analytics') {
          return { status: 200, headers: {}, data: JSON.stringify({ ok: true, distinctUserIds: ['u-admin'], totalReadings: 2 }), url: options.url };
        }
        if (path === 'GET /api/v1/admin/announcements-audit/audit-logs') {
          return { status: 200, headers: {}, data: JSON.stringify({ ok: true, items: [], total: 0 }), url: options.url };
        }
        if (path === 'GET /api/v1/admin/system-data/reconciliation') {
          return { status: 200, headers: {}, data: JSON.stringify({ ok: true, reconciliation: { syncCursorHead: 8 } }), url: options.url };
        }
        return { status: 404, headers: {}, data: JSON.stringify({ error: `Unexpected ${path}` }), url: options.url };
      }
    };

    const host = createMobileHost({
      sqlExecutor,
      vault,
      nativeHttp: true,
      capacitorHttp: mockCapHttp,
      initialServerUrl: 'https://sync.yijing.example'
    });

    const localChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'mobile-sync-local',
      question: '移动端本地待同步六爻盘'
    });
    await host.storage.saveReading(localChart);

    const auth = await host.apiClient.login({ account: 'admin', password: 'Password123!' });
    expect(auth.connected).toBe(true);
    expect(auth.user?.role).toBe('admin');

    const preflight = await host.syncBridge.preflightServerSync();
    expect(preflight.serverCursor).toBe(7);

    const synced = await host.syncBridge.runServerSync();
    expect(synced.nextCursor).toBe(8);
    expect((await host.storage.listReadings()).total).toBe(2);
    expect(await host.storage.getReadingDetail(remoteChart.chartId)).not.toBeNull();

    // Verify all 5 consolidated admin workspaces work symmetrically on Mobile
    const admin = host.apiClient.admin!;
    expect((await admin.getOverview()).activeUsersCount).toBe(4);
    expect((await admin.listUsers()).total).toBe(0);
    expect(await admin.listManagedAiConfigs()).toEqual([]);
    expect((await admin.getCohortAnalytics()).distinctUserIds).toEqual(['u-admin']);
    expect((await admin.listAuditLogs()).total).toBe(0);
    expect((await admin.getReconciliation()).syncCursorHead).toBe(8);

    expect(calledPaths).toContain('POST /api/v1/sync/preflight');
    expect(calledPaths).toContain('POST /api/v1/sync/push-pull');
    expect(calledPaths).toContain('GET /api/v1/admin/users-access/users');
    expect(calledPaths).toContain('GET /api/v1/admin/managed-ai/configs');
    expect(calledPaths).toContain('POST /api/v1/admin/strategy-cohort/analytics');
    expect(calledPaths).toContain('GET /api/v1/admin/announcements-audit/audit-logs');
    expect(calledPaths).toContain('GET /api/v1/admin/system-data/reconciliation');

    sqlExecutor.close();
  });

  it('syncs encrypted WebDAV E2EE deltas across two mobile SQLite devices through CORS-free CapacitorHttp', async () => {
    const webdav = createMockWebDavCapacitorHttp();
    const sqlA = createNodeSqliteExecutor();
    const sqlB = createNodeSqliteExecutor();
    const vaultA = createMobileSecureVault({ useMemoryOnly: true });
    const vaultB = createMobileSecureVault({ useMemoryOnly: true });

    const deviceA = createMobileHost({
      sqlExecutor: sqlA,
      vault: vaultA,
      deviceId: 'mobile-ios-a',
      nativeHttp: true,
      capacitorHttp: webdav.http
    });
    const deviceB = createMobileHost({
      sqlExecutor: sqlB,
      vault: vaultB,
      deviceId: 'mobile-android-b',
      nativeHttp: true,
      capacitorHttp: webdav.http
    });

    const chart = divine({
      mode: 'zhouyi',
      method: 'dayan',
      seed: 'webdav-e2ee-mobile',
      question: '移动端 WebDAV E2EE 跨机同步验证'
    });
    await deviceA.storage.saveReading(chart);
    await deviceA.storage.upsertVerification(chart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '如期成事',
      feedbackTags: ['象辞吻合'],
      userNotes: 'WebDAV 加密同步'
    });

    const target = {
      provider: 'webdav' as const,
      endpointUrl: 'https://dav.example.com',
      basePath: '/yijing-sync',
      username: 'alice',
      password: 'app-password-secret'
    };

    const statusA = await deviceA.syncBridge.saveCloudTarget(target, 'strong-e2ee-passphrase');
    expect(statusA.mode).toBe('webdav');
    // Raw credential must stay in secure vault, never exposed on syncStatus.cloudTarget
    expect(statusA.cloudTarget?.provider === 'webdav' && statusA.cloudTarget.password).toBeUndefined();
    expect(await vaultA.get('sync.cloudCredential')).toBe('app-password-secret');

    const pushRes = await deviceA.syncBridge.runCloudSync();
    expect(pushRes.ok).toBe(true);
    expect(webdav.requests.some((r) => r.method === 'MKCOL')).toBe(true);
    expect(webdav.requests.some((r) => r.method === 'PUT')).toBe(true);

    await deviceB.syncBridge.saveCloudTarget(target, 'strong-e2ee-passphrase');
    const pullRes = await deviceB.syncBridge.runCloudSync();
    expect(pullRes.ok).toBe(true);

    const detailB = await deviceB.storage.getReadingDetail(chart.chartId);
    expect(detailB).not.toBeNull();
    expect(detailB?.reading.question).toBe('移动端 WebDAV E2EE 跨机同步验证');
    expect(detailB?.verification?.outcome).toBe('accurate');

    // Verify S3 E2EE target validation and secret isolation into vault
    const s3Status = await deviceB.syncBridge.saveCloudTarget(
      {
        provider: 's3',
        endpointUrl: 'https://r2.example.com',
        region: 'auto',
        bucket: 'yijing-mobile-sync',
        prefix: 'yijing-sync/',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 's3-super-secret-key',
        forcePathStyle: true
      },
      's3-passphrase'
    );
    expect(s3Status.mode).toBe('s3');
    expect(s3Status.cloudTarget?.provider === 's3' && s3Status.cloudTarget.secretAccessKey).toBeUndefined();
    expect(await vaultB.get('sync.cloudCredential')).toBe('s3-super-secret-key');

    sqlA.close();
    sqlB.close();
  });

  it('round-trips .yijing v2 plain/encrypted archives and native Filesystem/Share bridge', async () => {
    const sqlSrc = createNodeSqliteExecutor();
    const sqlPlainDst = createNodeSqliteExecutor();
    const sqlEncDst = createNodeSqliteExecutor();

    const writtenFiles = new Map<string, string>();
    const sharedPayloads: Array<{ title?: string; url?: string }> = [];

    const mockFs = {
      async writeFile(opts: { path: string; data: string }) {
        writtenFiles.set(opts.path, opts.data);
        return { uri: `file:///cache/${opts.path}` };
      },
      async readFile(opts: { path: string }) {
        const key = opts.path.replace(/^file:\/\/\/cache\//, '');
        return { data: writtenFiles.get(key) ?? '' };
      }
    };
    const mockShare = {
      async share(opts: { title?: string; url?: string }) {
        sharedPayloads.push(opts);
        return { activityType: 'com.apple.UIKit.activity.AirDrop' };
      }
    };

    const src = createMobileHost({
      sqlExecutor: sqlSrc,
      vault: createMobileSecureVault({ useMemoryOnly: true }),
      nativeHttp: false,
      fileBridge: { native: true, filesystem: mockFs, share: mockShare }
    });

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'archive-roundtrip-mobile',
      question: '测试便携档案导入导出'
    });
    await src.storage.saveReading(chart);
    await src.storage.upsertVerification(chart.chartId, {
      outcome: 'partial',
      accuracyScore: 4,
      timingMatch: 'exact',
      actualEvent: '大体吻合',
      feedbackTags: [],
      userNotes: '归档校验'
    });

    // 1. Plain .yijing v2 export via native SAF/Share bridge + import from device
    const exportedFile = await src.exportArchiveToDevice({ scope: 'full', includeAiKeys: false });
    expect(exportedFile.mode).toBe('native-share');
    expect(sharedPayloads).toHaveLength(1);
    expect(sharedPayloads[0].url).toBe(exportedFile.uri);

    const plainDst = createMobileHost({
      sqlExecutor: sqlPlainDst,
      vault: createMobileSecureVault({ useMemoryOnly: true }),
      nativeHttp: false,
      fileBridge: { native: true, filesystem: mockFs, share: mockShare }
    });
    const plainImport = await plainDst.importArchiveFromDevice({ path: exportedFile.uri! });
    expect(plainImport.readings).toBe(1);
    expect(plainImport.verifications).toBe(1);

    // 2. AES-256-GCM Encrypted .yijing v2 round-trip + wrong passphrase rejection
    const encryptedArchive = await src.syncBridge.exportArchive({
      scope: 'full',
      includeAiKeys: false,
      passphrase: 'archive-secret-passphrase'
    });
    expect(encryptedArchive.format).toBe('yijing-archive-encrypted');

    const encDst = createMobileHost({
      sqlExecutor: sqlEncDst,
      vault: createMobileSecureVault({ useMemoryOnly: true }),
      nativeHttp: false
    });
    await expect(encDst.syncBridge.importArchive(encryptedArchive, 'wrong-pass')).rejects.toThrow();
    const encImport = await encDst.syncBridge.importArchive(
      encryptedArchive,
      'archive-secret-passphrase'
    );
    expect(encImport.readings).toBe(1);

    // Direct fileBridge helper verification (native readFile + browser Blob download fallback + File import)
    const readBack = await importMobileArchiveFile(
      { path: exportedFile.uri!, directory: Directory.Cache },
      { filesystem: mockFs }
    );
    expect(readBack.content).toContain('"yijing-archive"');

    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    const createObjectUrlSpy = vi.fn(() => 'blob:mock-yijing-archive');
    const revokeObjectUrlSpy = vi.fn();
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectUrlSpy, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectUrlSpy, configurable: true });
    vi.useFakeTimers();
    try {
      const browserExport = await exportMobileArchiveFile('preview.yijing', '{}', { native: false });
      expect(browserExport.mode).toBe('browser-download');
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-yijing-archive');
    } finally {
      vi.useRealTimers();
      anchorClickSpy.mockRestore();
      Object.defineProperty(URL, 'createObjectURL', { value: origCreateObjectUrl, configurable: true });
      Object.defineProperty(URL, 'revokeObjectURL', { value: origRevokeObjectUrl, configurable: true });
    }

    const browserFile = new File([readBack.content], 'from-picker.yijing', { type: 'application/json' });
    const importedFromFile = await importMobileArchiveFile(browserFile);
    expect(importedFromFile.filename).toBe('from-picker.yijing');
    expect(importedFromFile.content).toContain('"yijing-archive"');

    // Verify browser-preview fallback outside native Capacitor shell
    const previewRepo = createMobileRepository({ ownerId: 'preview-user' });
    expect(['indexeddb', 'memory']).toContain(previewRepo.backend);

    sqlSrc.close();
    sqlPlainDst.close();
    sqlEncDst.close();
  });

  it('preserves vault API key on masked **** upsert/test and routes native online SSE via CapacitorHttp transport', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });
    const capturedRequests: Array<{ url: string; headers?: Record<string, string> }> = [];
    const mockCapacitorHttp = {
      async request(opts: { url: string; method?: string; headers?: Record<string, string>; data?: unknown }) {
        capturedRequests.push({ url: opts.url, headers: opts.headers });
        if (opts.url.includes('/api/v1/auth/login')) {
          return {
            url: opts.url,
            status: 200,
            headers: { 'content-type': 'application/json' },
            data: { ok: true, token: 'tok-native-sse' }
          };
        }
        if (opts.url.includes('/api/v1/auth/me')) {
          return {
            url: opts.url,
            status: 200,
            headers: { 'content-type': 'application/json' },
            data: {
              ok: true,
              user: {
                id: 'u-native',
                username: 'native-user',
                email: 'native@example.com',
                displayName: '原生测试',
                role: 'user',
                status: 'active',
                bio: '',
                avatarUrl: 'preset:taiji',
                invitedBy: null,
                inviterName: null,
                inviteCode: null,
                registerNote: '',
                reviewedBy: null,
                reviewerName: null,
                reviewedAt: null,
                reviewNote: '',
                lastLoginAt: new Date().toISOString(),
                loginCount: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
              },
              accessPass: null,
              policy: {
                registrationMode: 'open',
                allowUserInvite: true,
                userInviteQuota: 5,
                userInviteAutoApprove: true,
                requireEmailOnRegister: false,
                requireReasonOnApproval: false,
                requireLoginToAccess: false,
                allowAccessCode: true,
                accessCodeSessionHours: 24
              }
            }
          };
        }
        if (opts.url.includes('/api/v1/system/announcements')) {
          return { url: opts.url, status: 200, headers: { 'content-type': 'application/json' }, data: { ok: true, items: [] } };
        }
        if (opts.url.includes('/api/v1/ai/interpret')) {
          const sse =
            'event: meta\ndata: {"type":"meta","chartId":"YJ-NAT","strategy":{"id":1,"version":1,"name":"v1"},"isManaged":true,"provider":"deepseek","model":"deepseek-flash","contextWindow":1048576,"reasoningEffort":"auto"}\n\n' +
            'event: delta\ndata: {"type":"delta","text":"原生传输通道成功"}\n\n' +
            'event: done\ndata: {"type":"done","chartId":"YJ-NAT","interpretation":"原生传输通道成功","provider":"deepseek","model":"deepseek-flash","latencyMs":8,"isManaged":true,"usage":null}\n\n';
          return { url: opts.url, status: 200, headers: { 'content-type': 'text/event-stream' }, data: sse };
        }
        return {
          url: opts.url,
          status: 200,
          headers: { 'content-type': 'application/json' },
          data: { choices: [{ message: { content: 'pong' } }] }
        };
      }
    };

    const host = createMobileHost({
      sqlExecutor,
      vault,
      nativeHttp: true,
      capacitorHttp: mockCapacitorHttp
    });

    // Masked **** key preservation on upsertAiConfig & testAiConnection
    const created = await host.storage.upsertAiConfig({
      name: '移动掩码渠道',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-real-mobile-secret-7766',
      model: 'gpt-5',
      isActive: true
    });
    expect(created.apiKey).toContain('****');

    await host.storage.upsertAiConfig({
      id: created.id,
      name: '移动掩码渠道',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: created.apiKey,
      model: 'gpt-5-mini',
      isActive: true
    });
    expect(await vault.get('ai.apiKey.移动掩码渠道')).toBe('sk-real-mobile-secret-7766');

    const probe = await host.apiClient.testAiConnection({
      id: created.id,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: created.apiKey,
      model: 'gpt-5-mini'
    });
    expect(probe.ok).toBe(true);
    const probeReq = capturedRequests.find((r) => r.url.includes('api.openai.com'));
    expect(probeReq?.headers?.Authorization).toBe('Bearer sk-real-mobile-secret-7766');

    // Native online SSE streaming routes through aiTransport (CapacitorHttp), not window.fetch
    await host.syncBridge.setServerUrl('https://yijing.example.com');
    await host.apiClient.login({ account: 'native-user', password: 'secret-password' });
    const chart = divine({ mode: 'liuyao', method: 'coins', seed: 'mobile-native-sse', question: '原生 SSE 路由' });
    await host.storage.saveReading(chart);

    const events: string[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => {
        if (ev.type === 'delta') events.push(ev.text);
      }
    );
    expect(events.join('')).toBe('原生传输通道成功');
    const sseReq = capturedRequests.find((r) => r.url.includes('/api/v1/ai/interpret'));
    expect(sseReq?.headers?.Authorization).toBe('Bearer tok-native-sse');

    // Renaming AI channel deletes old config name and old vault key
    await host.storage.upsertAiConfig({
      id: created.id,
      name: '移动掩码渠道-重命名',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: created.apiKey,
      model: 'gpt-5-mini',
      isActive: true
    });
    const names = (await host.storage.listAiConfigs()).map((c) => c.name);
    expect(names).toContain('移动掩码渠道-重命名');
    expect(names).not.toContain('移动掩码渠道');
    expect(await vault.get('ai.apiKey.移动掩码渠道')).toBeNull();
    expect(await vault.get('ai.apiKey.移动掩码渠道-重命名')).toBe('sk-real-mobile-secret-7766');

    sqlExecutor.close();
  });

  it('streams AI interpretations offline via split-chunk OpenAI SSE and online via connected server SSE', async () => {
    const sqlExecutor = createNodeSqliteExecutor();
    const vault = createMobileSecureVault({ useMemoryOnly: true });

    const encoder = new TextEncoder();
    const rawOpenaiSse = encoder.encode(
      'data: {"choices":[{"delta":{"reasoning_content":"先察世应"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"乾卦刚健，中正笃行。"}}]}\n\n' +
        'data: [DONE]\n\n'
    );
    const openaiChunks = [
      rawOpenaiSse.slice(0, 35),
      rawOpenaiSse.slice(35, 78),
      rawOpenaiSse.slice(78)
    ];

    const mockStreamFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/auth/login')) {
        return new Response(JSON.stringify({ ok: true, token: 'tok-online-ai' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/api/v1/auth/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              id: 'u-online',
              username: 'online-ai',
              email: 'online-ai@example.com',
              displayName: '在线测试用户',
              role: 'user',
              status: 'active',
              bio: '',
              avatarUrl: 'preset:taiji',
              invitedBy: null,
              inviterName: null,
              inviteCode: null,
              registerNote: '',
              reviewedBy: null,
              reviewerName: null,
              reviewedAt: null,
              reviewNote: '',
              lastLoginAt: new Date().toISOString(),
              loginCount: 1,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            },
            accessPass: null,
            policy: {
              registrationMode: 'open',
              allowUserInvite: true,
              userInviteQuota: 5,
              userInviteAutoApprove: true,
              requireEmailOnRegister: false,
              requireReasonOnApproval: false,
              requireLoginToAccess: true,
              allowAccessCode: true,
              accessCodeSessionHours: 24
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v1/system/announcements')) {
        return new Response(JSON.stringify({ ok: true, items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/api/v1/ai/interpret')) {
        const sse = [
          'event: meta\ndata: {"type":"meta","chartId":"YJ-SRV","strategy":{"id":1,"version":1,"name":"v1"},"isManaged":true,"provider":"deepseek","model":"deepseek-flash","contextWindow":1048576,"reasoningEffort":"auto"}\n\n',
          'event: delta\ndata: {"type":"delta","text":"服务端流式解卦成功"}\n\n',
          'event: done\ndata: {"type":"done","chartId":"YJ-SRV","interpretation":"服务端流式解卦成功","provider":"deepseek","model":"deepseek-flash","latencyMs":12,"isManaged":true,"usage":null}\n\n'
        ];
        return new Response(
          new ReadableStream({
            start(c) {
              for (const part of sse) c.enqueue(encoder.encode(part));
              c.close();
            }
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }
      return new Response(
        new ReadableStream({
          start(c) {
            for (const part of openaiChunks) c.enqueue(part);
            c.close();
          }
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    };

    const host = createMobileHost({
      sqlExecutor,
      vault,
      nativeHttp: false,
      fetchImpl: mockStreamFetch
    });

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'mobile-ai-stream-seed',
      question: '流式解卦验证'
    });
    await host.storage.saveReading(chart);

    // 1. Offline direct OpenAI-compatible SSE with split UTF-8 chunks
    await host.storage.upsertAiConfig({
      name: '直连 DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-direct-stream-key',
      model: 'deepseek-flash',
      isActive: true
    });
    const directEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => directEvents.push(ev)
    );
    expect(directEvents.filter((e) => e.type === 'reasoning').map((e) => e.text).join('')).toBe(
      '先察世应'
    );
    expect(directEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe(
      '乾卦刚健，中正笃行。'
    );

    // 2. Online connected server SSE (authenticated session required)
    await host.syncBridge.setServerUrl('https://ai.yijing.example');
    await host.apiClient.login({ account: 'online-ai', password: 'test-pass' });
    const serverEvents: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => serverEvents.push(ev)
    );
    expect(serverEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe(
      '服务端流式解卦成功'
    );

    sqlExecutor.close();
  });

  it('verifies CapacitorSqlExecutor WAL/tx, secureVault Keystore/Preferences backends, CapacitorHttp adapter, and MobileApp theme/backButton', async () => {
    // 1. CapacitorSqlExecutor WAL pragma & transaction rollback
    const executedSql: string[] = [];
    const mockDb: CapacitorSqliteHandle = {
      open: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      query: vi.fn(async (sql) => {
        executedSql.push(sql);
        return { values: [{ ok: 1 }] };
      }),
      run: vi.fn(async (sql) => {
        executedSql.push(sql);
        return { changes: { changes: 1, lastId: 1 } };
      }),
      execute: vi.fn(async (sql) => {
        executedSql.push(sql);
        return { changes: { changes: 0 } };
      })
    };
    const capSql = new CapacitorSqlExecutor({ connection: mockDb });
    const rows = await capSql.query<{ ok: number }>('SELECT 1 AS ok');
    expect(rows[0].ok).toBe(1);
    expect(executedSql[0]).toContain('PRAGMA journal_mode = WAL');
    expect(executedSql).toContain('PRAGMA synchronous = NORMAL');
    expect(executedSql).toContain('PRAGMA foreign_keys = ON');

    let configAttempts = 0;
    const flakyDb: CapacitorSqliteHandle = {
      open: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      query: vi.fn(async (sql) => {
        if (sql.includes('journal_mode') && configAttempts++ === 0) {
          throw new Error('pragma-fail');
        }
        return { values: [] };
      }),
      run: vi.fn(async () => ({})),
      execute: vi.fn(async () => ({}))
    };
    const retryingSql = new CapacitorSqlExecutor({ connection: flakyDb });
    await expect(retryingSql.query('SELECT 1')).rejects.toThrow('pragma-fail');
    await expect(retryingSql.query('SELECT 1')).resolves.toEqual([]);
    expect(flakyDb.open).toHaveBeenCalledTimes(2);
    await retryingSql.close();

    await capSql.transaction(async (tx) => {
      await (tx ?? capSql).execute('INSERT INTO t VALUES (?)', ['a']);
    });
    expect(executedSql).toContain('BEGIN IMMEDIATE;');
    expect(executedSql).toContain('COMMIT;');

    await expect(
      capSql.transaction(async () => {
        throw new Error('tx-abort');
      })
    ).rejects.toThrow('tx-abort');
    expect(executedSql).toContain('ROLLBACK;');
    await capSql.close();

    // 2. SecureVault Keystore hook & Preferences fallback
    const ksStore = new Map<string, string>();
    const keystorePlugin: NativeKeystorePlugin = {
      async get({ key }) {
        return { value: ksStore.get(key) ?? null };
      },
      async set({ key, value }) {
        ksStore.set(key, value);
      },
      async remove({ key }) {
        ksStore.delete(key);
      },
      async keys() {
        return { value: [...ksStore.keys()] };
      }
    };
    const ksVault = createMobileSecureVault({ keystorePlugin });
    expect(ksVault.backend).toBe('keystore');
    await ksVault.set('token', 'ks-secret');
    expect(await ksVault.get('token')).toBe('ks-secret');

    const prefStore = new Map<string, string>();
    const prefsPlugin: PreferencesPluginLike = {
      async get({ key }) {
        return { value: prefStore.get(key) ?? null };
      },
      async set({ key, value }) {
        prefStore.set(key, value);
      },
      async remove({ key }) {
        prefStore.delete(key);
      },
      async keys() {
        return { keys: [...prefStore.keys()] };
      }
    };
    const prefVault = createMobileSecureVault({ keystorePlugin: null, preferencesPlugin: prefsPlugin });
    expect(prefVault.backend).toBe('preferences');
    await prefVault.set('k1', 'v1');
    expect(await prefVault.get('k1')).toBe('v1');

    // 3. CapacitorHttp routes REST natively while SSE uses fetch
    const capReqSpy = vi.fn(async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: '{"ok":true}',
      url: 'https://api.example.com/ping'
    }));
    const fetchSpy = vi.fn(
      async () => new Response('data: {"type":"delta","text":"hi"}\n\n', { status: 200 })
    );
    const mobileFetch = createMobileFetch({
      native: true,
      capacitorHttp: { request: capReqSpy },
      fetchImpl: fetchSpy as unknown as typeof globalThis.fetch
    });
    const restRes = await mobileFetch('https://api.example.com/ping', { method: 'GET' });
    expect(await restRes.json()).toEqual({ ok: true });
    expect(capReqSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    await mobileFetch('https://api.example.com/api/v1/ai/interpret', {
      method: 'POST',
      headers: { Accept: 'text/event-stream' },
      body: JSON.stringify({ stream: true })
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 4. MobileApp 4-theme status-bar sync + hardware back button
    const setStyle = vi.fn(async () => undefined);
    const setBackgroundColor = vi.fn(async () => undefined);
    for (const [themeId, expectedStyle] of [
      ['xuanzhi', Style.Light],
      ['yaomo', Style.Dark],
      ['minimal-light', Style.Light],
      ['minimal-dark', Style.Dark]
    ] as const) {
      await syncStatusBarTheme(themeId, {
        native: true,
        statusBar: { setStyle, setBackgroundColor }
      });
      expect(setStyle).toHaveBeenLastCalledWith({ style: expectedStyle });
    }
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe(
      '#09090B'
    );

    let backCallback: ((ev: { canGoBack: boolean }) => void) | null = null;
    const minimizeApp = vi.fn(async () => undefined);
    const removeListener = vi.fn(async () => undefined);
    const sqlExecutor = createNodeSqliteExecutor();
    const uiHost = createMobileHost({
      sqlExecutor,
      vault: createMobileSecureVault({ useMemoryOnly: true }),
      nativeHttp: false
    });

    const { unmount } = render(
      <MobileApp
        host={uiHost}
        defaultTheme="yaomo"
        native={true}
        statusBar={{ setStyle, setBackgroundColor }}
        capApp={{
          async addListener(_ev, cb) {
            backCallback = cb;
            return { remove: removeListener };
          },
          minimizeApp,
          exitApp: vi.fn(async () => undefined)
        }}
      />
    );

    await waitFor(() => expect(backCallback).not.toBeNull());
    backCallback!({ canGoBack: false });
    expect(minimizeApp).toHaveBeenCalledTimes(1);

    unmount();
    expect(removeListener).toHaveBeenCalledTimes(1);
    sqlExecutor.close();
  });

  it('verifies Vite production dist splits AdminShell into an async non-preloaded chunk with ZERO CLI/Skill code', () => {
    const distDir = resolve(process.cwd(), 'dist');
    expect(existsSync(distDir)).toBe(true);
    expect(existsSync(resolve(distDir, 'index.html'))).toBe(true);

    const assetsDir = resolve(distDir, 'assets');
    const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
    const adminChunk = jsFiles.find((f) => /AdminShell|admin/i.test(f));
    expect(adminChunk).toBeDefined();

    const adminContent = readFileSync(resolve(assetsDir, adminChunk!), 'utf8');
    expect(adminContent).toContain('RESTORE_CONFIRMED');

    const entryChunk = jsFiles.find((f) => f.startsWith('index-'));
    expect(entryChunk).toBeDefined();
    const entryContent = readFileSync(resolve(assetsDir, entryChunk!), 'utf8');
    expect(entryContent).not.toContain('RESTORE_CONFIRMED');
    expect(entryContent).not.toMatch(
      new RegExp(`from\\s*["']\\.\\/${adminChunk!.replace('.', '\\.')}["']`)
    );

    const indexHtml = readFileSync(resolve(distDir, 'index.html'), 'utf8');
    expect(indexHtml).toContain('viewport-fit=cover');
    expect(indexHtml).not.toContain(adminChunk!);

    // Verify mobile.css respects safe-area insets and contains ZERO hardcoded hex colors
    const mobileCss = readFileSync(resolve(process.cwd(), 'src/styles/mobile.css'), 'utf8');
    expect(mobileCss).toContain('env(safe-area-inset-top');
    expect(mobileCss).toContain('env(safe-area-inset-bottom');
    expect(mobileCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    // Strictly ZERO CLI or Agent Skill detector/installer references across src/** and dist/**
    const forbiddenRe = /detect-harnesses|install-skill|bundle-skill|harness-detector|agent-skill-installer/i;
    const scanDir = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          scanDir(full);
        } else if (/\.(ts|tsx|js|css|html)$/.test(entry.name)) {
          const text = readFileSync(full, 'utf8');
          expect(text, `Forbidden CLI/Skill reference found in ${full}`).not.toMatch(forbiddenRe);
        }
      }
    };
    scanDir(resolve(process.cwd(), 'src'));
    scanDir(distDir);
  });
  it('falls back to defaultServerUrl only when no persisted vault serverUrl, no initialServerUrl, and no manual disconnect exists', async () => {
    // ① 有持久化 vault serverUrl 时忽略 defaultServerUrl
    const sqlA = createNodeSqliteExecutor();
    const vaultA = createMobileSecureVault({ useMemoryOnly: true });
    await vaultA.set('sync.serverUrl', 'https://persisted.example.com');
    const hostA = createMobileHost({ sqlExecutor: sqlA, vault: vaultA, nativeHttp: false, defaultServerUrl: 'https://default.example.com' });
    expect((await hostA.syncBridge.getStatus()).serverUrl).toBe('https://persisted.example.com');

    // ② 有 initialServerUrl 时忽略 defaultServerUrl
    const sqlB = createNodeSqliteExecutor();
    const vaultB = createMobileSecureVault({ useMemoryOnly: true });
    const hostB = createMobileHost({
      sqlExecutor: sqlB,
      vault: vaultB,
      nativeHttp: false,
      initialServerUrl: 'https://initial.example.com',
      defaultServerUrl: 'https://default.example.com'
    });
    expect((await hostB.syncBridge.getStatus()).serverUrl).toBe('https://initial.example.com');

    // ③ 无持久化、无 initialServerUrl 时使用 defaultServerUrl
    const sqlC = createNodeSqliteExecutor();
    const vaultC = createMobileSecureVault({ useMemoryOnly: true });
    const hostC = createMobileHost({ sqlExecutor: sqlC, vault: vaultC, nativeHttp: false, defaultServerUrl: 'https://default.example.com' });
    expect((await hostC.syncBridge.getStatus()).serverUrl).toBe('https://default.example.com');
    expect(await vaultC.get('sync.serverUrl')).toBe('https://default.example.com');

    // ④ 主动断开后防回弹
    await hostC.syncBridge.setServerUrl(null);
    expect((await hostC.syncBridge.getStatus()).serverUrl).toBeNull();
    const sqlD = createNodeSqliteExecutor();
    const vaultD = createMobileSecureVault({ useMemoryOnly: true });
    const hostD = createMobileHost({ sqlExecutor: sqlD, vault: vaultD, nativeHttp: false, defaultServerUrl: 'https://default.example.com' });
    expect((await hostD.syncBridge.getStatus()).serverUrl).toBeNull();

    // ⑤ 再次配置后清除防回弹标记，defaultServerUrl 恢复生效
    await hostD.syncBridge.setServerUrl('https://custom.example.com');
    expect((await hostD.syncBridge.getStatus()).serverUrl).toBe('https://custom.example.com');
    const sqlE = createNodeSqliteExecutor();
    const vaultE = createMobileSecureVault({ useMemoryOnly: true });
    const hostE = createMobileHost({ sqlExecutor: sqlE, vault: vaultE, nativeHttp: false, defaultServerUrl: 'https://default.example.com' });
    expect((await hostE.syncBridge.getStatus()).serverUrl).toBe('https://default.example.com');

    sqlA.close();
    sqlB.close();
    sqlC.close();
    sqlD.close();
    sqlE.close();
  });

  it('preserves existing WebDAV/S3 targetConfig and silently ignores invalid defaultServerUrl', async () => {
    // ① 已有 WebDAV targetConfig 时不被 defaultServerUrl 覆盖
    const sqlW = createNodeSqliteExecutor();
    const vaultW = createMobileSecureVault({ useMemoryOnly: true });
    const hostW = createMobileHost({ sqlExecutor: sqlW, vault: vaultW, nativeHttp: false, defaultServerUrl: 'https://default.example.com' });
    await hostW.syncBridge.getStatus(); // 触发初始化建表
    // 模拟已有 WebDAV 云同步目标
    await hostW.syncBridge.saveCloudTarget(
      { provider: 'webdav', endpointUrl: 'https://dav.example.com', basePath: '/sync', username: 'u', password: 'p' },
      'test-pass'
    );
    // 清除 defaultServerUrl 写入的 serverUrl，模拟老用户升级后首次打开
    await vaultW.set('sync.serverUrl', null as unknown as string);
    const hostW2 = createMobileHost({ sqlExecutor: sqlW, vault: vaultW, nativeHttp: false, defaultServerUrl: 'https://default.example.com' });
    expect((await hostW2.syncBridge.getStatus()).serverUrl).toBeNull();

    // ② 非法 defaultServerUrl 静默忽略不抛错
    const sqlBad1 = createNodeSqliteExecutor();
    const vaultBad1 = createMobileSecureVault({ useMemoryOnly: true });
    const hostBad1 = createMobileHost({ sqlExecutor: sqlBad1, vault: vaultBad1, nativeHttp: false, defaultServerUrl: 'not-a-url' });
    expect((await hostBad1.syncBridge.getStatus()).serverUrl).toBeNull();

    const sqlBad2 = createNodeSqliteExecutor();
    const vaultBad2 = createMobileSecureVault({ useMemoryOnly: true });
    const hostBad2 = createMobileHost({ sqlExecutor: sqlBad2, vault: vaultBad2, nativeHttp: false, defaultServerUrl: 'http://public.example.com' });
    expect((await hostBad2.syncBridge.getStatus()).serverUrl).toBeNull();

    sqlW.close();
    sqlBad1.close();
    sqlBad2.close();
  });
});

