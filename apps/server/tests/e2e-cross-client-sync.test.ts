import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { divine } from '@yijing/core';
import {
  AdminSanitizedBackupExportSchema,
  type SyncReadingPayload,
  type SyncVerificationPayload
} from '@yijing/contracts';
import {
  CloudSyncEngine,
  ServerSyncEngine,
  SqlLocalRepository,
  WebDavSyncTransport,
  computeRecordContentHash,
  exportYijingArchive,
  type SqlExecutor,
  type SqlParam
} from '@yijing/sync';
import type { HttpTransport } from '@yijing/ai';
import { createServerApp, type ServerAppInstance } from '../src/app.js';
import { createWebHost } from '../../web/src/host/webHost.js';

const cleanupCallbacks: Array<() => void> = [];

afterEach(() => {
  while (cleanupCallbacks.length > 0) {
    cleanupCallbacks.pop()?.();
  }
});

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupCallbacks.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createNodeSqliteExecutor(dbPath: string): { executor: SqlExecutor; db: DatabaseSync } {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
  cleanupCallbacks.push(() => db.close());

  const toSqlParams = (params: readonly SqlParam[] = []): SQLInputValue[] =>
    params.map((p) => p as SQLInputValue);

  const executor: SqlExecutor = {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      return db.prepare(sql).all(...toSqlParams(params)) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      const res = db.prepare(sql).run(...toSqlParams(params));
      return { changes: Number(res.changes), lastInsertRowid: res.lastInsertRowid };
    }
  };
  return { executor, db };
}

function createServerFetch(app: ServerAppInstance['app']): typeof fetch {
  return async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    return app.fetch(req);
  };
}

function createMockWebDavFetch(rootBaseUrl: string): {
  fetchImpl: typeof fetch;
  objects: Map<string, { body: string; etag: string }>;
} {
  const objects = new Map<string, { body: string; etag: string }>();
  const dirs = new Set<string>(['/']);
  let etagCounter = 1;

  const toPath = (rawUrl: string): string => {
    const parsed = new URL(rawUrl, rootBaseUrl);
    return decodeURIComponent(parsed.pathname).replace(/\/+$/, '') || '/';
  };

  const escapeXml = (val: string) =>
    val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const fetchImpl: typeof fetch = async (input, init) => {
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const pathname = toPath(url);

    if (method === 'MKCOL') {
      dirs.add(pathname);
      return new Response(null, { status: 201 });
    }

    if (method === 'GET') {
      const entry = objects.get(pathname);
      if (!entry) return new Response('Not Found', { status: 404 });
      return new Response(entry.body, {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: entry.etag }
      });
    }

    if (method === 'PUT') {
      const existing = objects.get(pathname);
      const ifMatch = headers.get('if-match');
      const ifNoneMatch = headers.get('if-none-match');
      if (ifNoneMatch === '*' && existing) {
        return new Response('Precondition Failed', { status: 412 });
      }
      if (ifMatch && (!existing || existing.etag !== ifMatch)) {
        return new Response('Precondition Failed', { status: 412 });
      }
      const rawBody = init?.body;
      const bodyText = typeof rawBody === 'string'
        ? rawBody
        : (rawBody instanceof Uint8Array ? new TextDecoder().decode(rawBody) : '');
      const etag = `"etag-${etagCounter++}"`;
      objects.set(pathname, { body: bodyText, etag });
      return new Response(null, { status: existing ? 204 : 201, headers: { ETag: etag } });
    }

    if (method === 'DELETE') {
      objects.delete(pathname);
      return new Response(null, { status: 204 });
    }

    if (method === 'PROPFIND') {
      const prefix = pathname === '/' ? '/' : `${pathname}/`;
      const responses: string[] = [];
      for (const [objPath, entry] of objects.entries()) {
        if (!objPath.startsWith(prefix)) continue;
        const remainder = objPath.slice(prefix.length);
        if (!remainder || remainder.includes('/')) continue;
        responses.push(
          `<d:response><d:href>${escapeXml(objPath)}</d:href><d:propstat><d:prop><d:getetag>${escapeXml(entry.etag)}</d:getetag><d:getcontentlength>${Buffer.byteLength(entry.body, 'utf8')}</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
        );
      }
      const xml = `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`;
      return new Response(xml, { status: 207, headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
    }

    return new Response('Method Not Allowed', { status: 405 });
  };

  return { fetchImpl, objects };
}

function createMockAiTransport(): HttpTransport {
  return {
    async request() {
      const body = JSON.stringify({
        model: 'deepseek-v4-pro',
        choices: [{ message: { content: '连接正常' } }],
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 }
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
      const body = 'data: {"choices":[{"delta":{"content":"乾卦刚健中正"}}]}\n\ndata: [DONE]\n\n';
      return {
        status: 200,
        ok: true,
        headers: { 'content-type': 'text/event-stream' },
        text: async () => body,
        async *stream() {
          yield body;
        }
      };
    }
  };
}

function chartToReadingPayload(chart: ReturnType<typeof divine>, ts: string): SyncReadingPayload {
  const summary = chart.mode === 'liuyao'
    ? (chart.liuyao?.diagnosis.summary ?? '')
    : (chart.mode === 'meihua'
      ? (chart.meihua?.diagnosis.summary ?? '')
      : (chart.zhouyi?.diagnosis.summary ?? ''));
  return {
    chartId: chart.chartId,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    mode: chart.mode,
    method: chart.method,
    question: chart.question,
    categoryId: chart.category.id as SyncReadingPayload['categoryId'],
    categoryName: chart.category.name,
    benName: chart.hexagrams.ben.fullName,
    bianName: chart.hexagrams.bian?.fullName ?? '',
    ruleSummary: summary.slice(0, 4000),
    strategyVersion: 1,
    chart: chart as unknown as Record<string, unknown>
  };
}

describe('Cross-Client E2E Interoperability (Web + Desktop SQLite + Mobile SQLite + Server + WebDAV E2EE + .yijing + SPA)', () => {
  it('syncs Web, Desktop(node:sqlite WAL), and Mobile(node:sqlite WAL) end-to-end via Sync v3 with unified contentHash, conflicts, tombstones, cleared receipts, and encrypted AI keys', async () => {
    const dir = createTempDir('yijing-e2e-sync-');
    const serverDbPath = join(dir, 'server.db');
    const instance = createServerApp({
      dbPath: serverDbPath,
      keyring: false,
      masterKey: 'e2e-cross-client-master-key-123456',
      adminUsername: 'admin',
      adminPassword: 'AdminPassword123!',
      rateLimit: false,
      webDistDir: false,
      aiTransport: createMockAiTransport()
    });
    cleanupCallbacks.push(() => instance.close());

    // Confirm server SQLite is genuinely running in WAL mode
    const journalMode = instance.db.client.sqlite.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    expect(journalMode.journal_mode.toLowerCase()).toBe('wal');

    const serverUrl = 'http://127.0.0.1:3864';
    const serverFetch = createServerFetch(instance.app);

    // 1. Web Client (real createWebHost from apps/web/src/host/webHost.ts)
    const webHost = createWebHost({
      dbName: 'e2e-web',
      deviceId: 'web-client-1',
      initialServerUrl: serverUrl,
      fetchImpl: serverFetch
    });

    const regState = await webHost.apiClient.register({
      username: 'alice_e2e',
      email: 'alice@example.com',
      password: 'AlicePassword123!',
      displayName: '易友小艾'
    });
    expect(regState.connected).toBe(true);
    expect(regState.user?.username).toBe('alice_e2e');
    const userId = regState.user!.id;

    // Verify aligned /api/v1/auth/profile & /api/v1/auth/sessions endpoints via Web client
    const updatedUser = await webHost.apiClient.updateProfile({
      displayName: '易友小艾（全端同步）',
      avatarUrl: 'preset:taiji',
      bio: '六爻与梅花双修'
    });
    expect(updatedUser.displayName).toBe('易友小艾（全端同步）');
    expect(updatedUser.avatarUrl).toBe('preset:taiji');

    // Obtain Bearer tokens for Desktop and Mobile clients
    const loginForClient = async (deviceLabel: string): Promise<string> => {
      const res = await serverFetch(`${serverUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: 'alice_e2e', password: 'AlicePassword123!', deviceLabel })
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { token: string };
      return body.token;
    };
    const [desktopToken, mobileToken] = await Promise.all([
      loginForClient('desktop-tauri'),
      loginForClient('mobile-capacitor')
    ]);
    const sessions = await webHost.apiClient.listSessions();
    expect(sessions.length).toBeGreaterThanOrEqual(3);

    // 2. Desktop Client (real SqlLocalRepository on Node 22 node:sqlite WAL + ServerSyncEngine)
    const desktopSql = createNodeSqliteExecutor(join(dir, 'desktop.db'));
    const desktopRepo = new SqlLocalRepository(desktopSql.executor, { ownerId: userId, deviceId: 'desktop-client-1' });
    await desktopRepo.init();
    const desktopSync = new ServerSyncEngine({
      repository: desktopRepo,
      serverUrl,
      authToken: desktopToken,
      includeAiKeys: true,
      fetch: serverFetch
    });

    // 3. Mobile Client (real SqlLocalRepository on Node 22 node:sqlite WAL + ServerSyncEngine)
    const mobileSql = createNodeSqliteExecutor(join(dir, 'mobile.db'));
    const mobileRepo = new SqlLocalRepository(mobileSql.executor, { ownerId: userId, deviceId: 'mobile-client-1' });
    await mobileRepo.init();
    const mobileSync = new ServerSyncEngine({
      repository: mobileRepo,
      serverUrl,
      authToken: mobileToken,
      includeAiKeys: true,
      fetch: serverFetch
    });

    // Cast 3 real hexagrams using @yijing/core on Web, Desktop, and Mobile respectively
    const webChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'e2e-web-liuyao-1',
      question: 'Web端六爻起卦：新版本发布顺利否？',
      datetime: '2026-05-01T09:00:00+08:00'
    });
    await webHost.storage.saveReading(webChart);
    await webHost.storage.upsertVerification(webChart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '如期上线零故障',
      feedbackTags: ['用神准确'],
      userNotes: 'Web 端首测'
    });
    await webHost.storage.appendInterpretation({
      clientUid: 'e2e-web-interp-1',
      chartId: webChart.chartId,
      role: 'assistant',
      content: 'Web端本地古典理法首轮解读：用神旺相。',
      providerName: 'local-rule',
      model: 'classical-rule-engine',
      strategyVersionId: 1,
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: '2026-05-01T09:05:00.000Z'
    });
    const secretApiKey = 'sk-e2e-cross-client-secret-778899';
    await webHost.storage.upsertAiConfig({
      name: '跨端主力 DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: secretApiKey,
      model: 'deepseek-v4-pro',
      contextWindow: 1048576,
      reasoningEffort: 'medium',
      isActive: true
    });

    const desktopChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [5, 8],
      question: '桌面端梅花起卦：合作签约进展？',
      datetime: '2026-05-01T10:00:00+08:00'
    });
    const tDesktop = '2026-05-01T10:00:00.000Z';
    await desktopRepo.upsertReading(chartToReadingPayload(desktopChart, tDesktop));
    await desktopRepo.upsertVerification({
      chartId: desktopChart.chartId,
      outcome: 'partial',
      accuracyScore: 4,
      timingMatch: 'late',
      actualEvent: '延后两日签约',
      feedbackTags: ['应期偏晚'],
      userNotes: '桌面端复盘',
      createdAt: tDesktop,
      updatedAt: tDesktop,
      deletedAt: null
    });
    await desktopRepo.upsertInterpretation({
      clientUid: 'e2e-desktop-interp-1',
      chartId: desktopChart.chartId,
      role: 'assistant',
      content: '桌面端梅花解卦：体用比和，后期可成。',
      providerName: 'local-rule',
      model: 'classical-rule-engine',
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: '2026-05-01T10:02:00.000Z'
    });

    const mobileChart = divine({
      mode: 'zhouyi',
      method: 'dayan',
      seed: 'e2e-mobile-zhouyi-1',
      question: '移动端周易古筮：年度规划进退？',
      datetime: '2026-05-01T11:00:00+08:00'
    });
    const tMobile = '2026-05-01T11:00:00.000Z';
    await mobileRepo.upsertReading(chartToReadingPayload(mobileChart, tMobile));
    await mobileRepo.upsertInterpretation({
      clientUid: 'e2e-mobile-interp-1',
      chartId: mobileChart.chartId,
      role: 'assistant',
      content: '移动端周易古筮解卦：潜龙勿用，待时而动。',
      providerName: 'local-rule',
      model: 'classical-rule-engine',
      strategyVersion: 1,
      promptSnapshot: null,
      usage: null,
      createdAt: '2026-05-01T11:02:00.000Z'
    });

    // Web syncs first -> pushes reading, verification, interpretation, and encrypted API key
    const webPreflight1 = await webHost.syncBridge.preflightServerSync();
    expect(webPreflight1.conflicts).toHaveLength(0);
    expect(webPreflight1.toPushCount).toBe(4); // reading + verification + interpretation + aiConfig
    const webSync1 = await webHost.syncBridge.runServerSync();
    expect(webSync1.nextCursor).toBeGreaterThan(0);
    expect(webSync1.report.pushed).toBe(4);

    // Server DB MUST store API key encrypted at rest (never plaintext)
    const rawKeyRow = instance.db.client.sqlite
      .prepare("SELECT api_key FROM ai_configs WHERE owner_id = ? AND name = '跨端主力 DeepSeek'")
      .get(userId) as { api_key: string };
    expect(rawKeyRow.api_key.startsWith('enc:v1:')).toBe(true);
    expect(rawKeyRow.api_key).not.toContain(secretApiKey);

    // Verify unified contentHash byte-for-byte parity between server and @yijing/sync!
    const webPreflightAfter = await webHost.syncBridge.preflightServerSync();
    expect(webPreflightAfter.conflicts).toHaveLength(0);
    expect(webPreflightAfter.toPushCount).toBe(0);
    expect(webPreflightAfter.toPullCount).toBe(0);
    const serverReadingKey = webPreflightAfter.cloudKeys.find(
      (k) => k.entity === 'readings' && k.key === webChart.chartId
    );
    expect(serverReadingKey?.contentHash).toMatch(/^[a-f0-9]{64}$/);

    // Desktop syncs -> pushes Desktop records & pulls Web records + decrypted API key
    const desktopSync1 = await desktopSync.sync();
    expect(desktopSync1.cursor).toBeGreaterThan(webSync1.nextCursor);
    const desktopPulledWebReading = await desktopRepo.getReading(webChart.chartId);
    expect(desktopPulledWebReading?.question).toBe(webChart.question);
    const desktopPulledAi = await desktopRepo.getAiConfig('跨端主力 DeepSeek');
    expect(desktopPulledAi?.apiKey).toBe(secretApiKey);

    // Verify Desktop preflight hashes match server byte-for-byte for EVERY entity type!
    const desktopPreflightAligned = await desktopSync.preflight();
    expect(desktopPreflightAligned.conflicts).toHaveLength(0);
    expect(desktopPreflightAligned.toPushCount).toBe(0);
    expect(desktopPreflightAligned.toPullCount).toBe(0);
    const expectedAiHash = await computeRecordContentHash(
      'aiConfigs',
      desktopPulledAi as unknown as Record<string, unknown>
    );
    const serverAiKey = desktopPreflightAligned.cloudKeys.find(
      (k) => k.entity === 'aiConfigs' && k.key === '跨端主力 DeepSeek'
    );
    expect(serverAiKey?.contentHash).toBe(expectedAiHash);

    // Mobile syncs -> pushes Mobile records & pulls Web + Desktop records + decrypted API key
    const mobileSync1 = await mobileSync.sync();
    expect(mobileSync1.cursor).toBeGreaterThan(desktopSync1.cursor);
    expect((await mobileRepo.listReadings()).length).toBe(3);
    expect((await mobileRepo.getAiConfig('跨端主力 DeepSeek'))?.apiKey).toBe(secretApiKey);

    // Converge Web & Desktop to full 3-reading state
    await webHost.syncBridge.runServerSync();
    await desktopSync.sync();
    expect((await webHost.storage.listReadings()).total).toBe(3);
    expect((await desktopRepo.listReadings()).length).toBe(3);
    expect((await mobileRepo.listReadings()).length).toBe(3);

    // All 3 clients now preflight with 0 conflicts, 0 push, 0 pull!
    const [pfWeb, pfDesktop, pfMobile] = await Promise.all([
      webHost.syncBridge.preflightServerSync(),
      desktopSync.preflight(),
      mobileSync.preflight()
    ]);
    expect(pfWeb.conflicts).toHaveLength(0);
    expect(pfDesktop.conflicts).toHaveLength(0);
    expect(pfMobile.conflicts).toHaveLength(0);
    expect(pfWeb.toPushCount + pfWeb.toPullCount).toBe(0);
    expect(pfDesktop.toPushCount + pfDesktop.toPullCount).toBe(0);
    expect(pfMobile.toPushCount + pfMobile.toPullCount).toBe(0);

    // === Conflict Resolution 1: `local` wins ===
    const dEdit1 = (await desktopRepo.getReading(desktopChart.chartId))!;
    await desktopRepo.upsertReading({
      ...dEdit1,
      question: '桌面端并发修改-将被覆盖',
      updatedAt: '2026-05-01T12:00:00.000Z'
    });
    await desktopSync.sync();

    const mEdit1 = (await mobileRepo.getReading(desktopChart.chartId))!;
    await mobileRepo.upsertReading({
      ...mEdit1,
      question: '移动端选择 local 胜出版本',
      updatedAt: '2026-05-01T11:59:00.000Z' // intentionally older timestamp to prove `local` override!
    });
    const mPfConflict1 = await mobileSync.preflight();
    expect(mPfConflict1.conflicts.some((c) => c.entity === 'readings' && c.key === desktopChart.chartId)).toBe(true);
    await mobileSync.sync({
      conflictDecisions: [{ entity: 'readings', key: desktopChart.chartId, decision: 'local' }]
    });
    await desktopSync.sync();
    await webHost.syncBridge.runServerSync();
    expect((await desktopRepo.getReading(desktopChart.chartId))?.question).toBe('移动端选择 local 胜出版本');
    expect((await webHost.storage.getReadingDetail(desktopChart.chartId))?.reading.question).toBe('移动端选择 local 胜出版本');

    // === Conflict Resolution 2: `cloud` wins ===
    const webDetail = await webHost.storage.getReadingDetail(webChart.chartId);
    const updatedWebChart = {
      ...(webDetail!.chart as unknown as ReturnType<typeof divine>),
      question: 'Web端权威云端版本'
    };
    await webHost.storage.saveReading(updatedWebChart);
    await webHost.syncBridge.runServerSync();

    const dEdit2 = (await desktopRepo.getReading(webChart.chartId))!;
    await desktopRepo.upsertReading({
      ...dEdit2,
      question: '桌面端待放弃本地修改',
      updatedAt: '2026-05-01T13:00:00.000Z'
    });
    const dPfConflict2 = await desktopSync.preflight();
    expect(dPfConflict2.conflicts.some((c) => c.entity === 'readings' && c.key === webChart.chartId)).toBe(true);
    await desktopSync.sync({
      conflictDecisions: [{ entity: 'readings', key: webChart.chartId, decision: 'cloud' }]
    });
    expect((await desktopRepo.getReading(webChart.chartId))?.question).toBe('Web端权威云端版本');

    // === Conflict Resolution 3: `both` preserves both copies ===
    const dEdit3 = (await desktopRepo.getReading(mobileChart.chartId))!;
    await desktopRepo.upsertReading({
      ...dEdit3,
      question: '桌面端分支保留版本',
      updatedAt: '2026-05-01T14:00:00.000Z'
    });
    await desktopSync.sync();

    const mEdit3 = (await mobileRepo.getReading(mobileChart.chartId))!;
    await mobileRepo.upsertReading({
      ...mEdit3,
      question: '移动端分支保留版本',
      updatedAt: '2026-05-01T14:01:00.000Z'
    });
    const mPfConflict3 = await mobileSync.preflight();
    expect(mPfConflict3.conflicts.some((c) => c.entity === 'readings' && c.key === mobileChart.chartId)).toBe(true);
    await mobileSync.sync({
      conflictDecisions: [{ entity: 'readings', key: mobileChart.chartId, decision: 'both' }]
    });
    await desktopSync.sync();
    await webHost.syncBridge.runServerSync();

    const allMobileQuestions = (await mobileRepo.listReadings()).map((r) => r.question);
    const allDesktopQuestions = (await desktopRepo.listReadings()).map((r) => r.question);
    const allWebQuestions = (await webHost.storage.listReadings()).items.map((r) => r.question);
    for (const qList of [allMobileQuestions, allDesktopQuestions, allWebQuestions]) {
      expect(qList).toContain('桌面端分支保留版本');
      expect(qList).toContain('移动端分支保留版本');
    }

    // === Tombstone soft-delete + `cleared` receipt propagation ===
    await webHost.storage.deleteReading(webChart.chartId);
    await webHost.syncBridge.runServerSync();
    await desktopSync.sync();
    await mobileSync.sync();
    expect((await desktopRepo.getReading(webChart.chartId))?.deletedAt).toBeTruthy();
    expect((await mobileRepo.getReading(webChart.chartId))?.deletedAt).toBeTruthy();
    expect((await desktopRepo.listReadings()).some((r) => r.chartId === webChart.chartId)).toBe(false);

    // Clear receipt removes reading completely across Desktop -> Server -> Mobile & Web
    const clearTs = new Date(Date.now() + 60_000).toISOString();
    await desktopRepo.deleteReading(desktopChart.chartId, clearTs, { cleared: true, markDirty: true });
    await desktopSync.sync();
    await mobileSync.sync();
    await webHost.syncBridge.runServerSync();
    expect(await mobileRepo.getReading(desktopChart.chartId)).toBeNull();
    expect((await mobileRepo.getTombstone('readings', desktopChart.chartId))?.cleared).toBe(true);
    expect(await webHost.storage.getReadingDetail(desktopChart.chartId)).toBeNull();
  });

  it('signs in as admin via Web client and exercises all 5 consolidated /api/v1/admin/* workspaces with sanitized backup & requestId audit logs', async () => {
    const dir = createTempDir('yijing-e2e-admin-');
    const instance = createServerApp({
      dbPath: join(dir, 'admin.db'),
      keyring: false,
      masterKey: 'e2e-admin-master-key-abcdef123456',
      adminUsername: 'admin',
      adminPassword: 'AdminPassword123!',
      rateLimit: false,
      webDistDir: false,
      aiTransport: createMockAiTransport()
    });
    cleanupCallbacks.push(() => instance.close());

    const serverUrl = 'http://127.0.0.1:3864';
    const serverFetch = createServerFetch(instance.app);
    const webAdmin = createWebHost({
      dbName: 'e2e-admin-web',
      initialServerUrl: serverUrl,
      fetchImpl: serverFetch
    });

    const auth = await webAdmin.apiClient.login({
      account: 'admin',
      password: 'AdminPassword123!',
      deviceLabel: 'web-admin-console'
    });
    expect(auth.user?.role).toBe('admin');
    const admin = webAdmin.apiClient.admin!;

    // Workspace 1: users-access
    const createdUser = await admin.createUser({
      username: 'member_e2e',
      password: 'MemberPassword123!',
      displayName: '治理测试用户',
      role: 'user',
      status: 'active',
      bio: ''
    });
    const userDir = await admin.listUsers({ search: 'member_e2e' });
    expect(userDir.total).toBe(1);
    expect(userDir.items[0]?.id).toBe(createdUser.id);

    const policy = await admin.getAuthPolicy();
    expect(policy.registrationMode).toBe('open');
    const updatedPolicy = await admin.updateAuthPolicy({ allowAccessCode: true });
    expect(updatedPolicy.allowAccessCode).toBe(true);

    const invites = await admin.createInvitations({
      count: 1,
      maxUses: 2,
      role: 'user',
      autoApprove: true,
      prefix: 'YJ',
      note: 'E2E邀请码'
    });
    expect(invites).toHaveLength(1);
    const inviteCheck = await webAdmin.apiClient.verifyInviteCode(invites[0]!.code);
    expect(inviteCheck.valid).toBe(true);

    const accessCodes = await admin.createAccessCodes({
      count: 1,
      maxUses: 1,
      sessionHours: 12,
      prefix: 'AK',
      note: 'E2E访客码'
    });
    expect(accessCodes).toHaveLength(1);
    expect((await admin.listAccessCodes()).length).toBeGreaterThanOrEqual(1);
    expect((await admin.listReviews({ status: 'pending' }))).toEqual([]);
    expect((await admin.listAccessCodeSessions())).toEqual([]);

    // Workspace 2: managed-ai
    const managedCfg = await admin.upsertManagedAiConfig({
      name: '全站托管 DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-managed-admin-only-888888',
      model: 'deepseek-v4-pro',
      distributionScope: 'all_users',
      enabled: true,
      isActive: true
    });
    expect(managedCfg.provider).toBe('deepseek');
    expect((await admin.listManagedAiConfigs())).toHaveLength(1);
    const probeRes = await admin.probeManagedAi({ id: managedCfg.id });
    expect(probeRes.ok).toBe(true);
    const aiPolicy = await admin.updateAiPolicy({ dailyLimitPerUser: 20 });
    expect(aiPolicy.dailyLimitPerUser).toBe(20);
    const aiStats = await admin.getManagedAiStats();
    expect(aiStats.enabledManagedConfigs).toBe(1);
    const aiUsage = await admin.listManagedAiUsage({ limit: 10 });
    expect(Array.isArray(aiUsage.items)).toBe(true);

    // Workspace 3: strategy-cohort
    const cohort = await admin.getCohortAnalytics({ onlyVerified: false });
    expect(cohort.globalStrategy.version).toBe(1);
    const manualRes = await admin.createManualStrategy({
      name: 'E2E 群组策略调优',
      targetScope: 'global_default',
      patch: { liuyaoWeights: { xunkongPenalty: 1.35 } },
      changeSummary: 'E2E 群组策略调优',
      rationale: 'E2E 联调验证群组下发与回滚',
      apply: true
    });
    expect(manualRes.run.status).toBe('applied');
    const optRuns = await admin.listCohortOptimizations({ limit: 10 });
    expect(optRuns.total).toBeGreaterThanOrEqual(1);
    const rollbackRes = await admin.rollbackCohortProposal(manualRes.run.id);
    expect(rollbackRes.ok).toBe(true);
    expect(rollbackRes.restoredVersion).toBe(1);

    // Workspace 4: announcements-audit
    const ann = await admin.createAnnouncement({
      title: 'E2E 全站通知',
      content: '五大管理工作区联调通过',
      level: 'info',
      audience: 'all',
      dismissible: true,
      pinned: true,
      enabled: true
    });
    expect((await admin.listAnnouncements()).some((a) => a.id === ann.id)).toBe(true);
    const refreshedAuth = await webAdmin.apiClient.getAuthState();
    expect(refreshedAuth.announcements?.some((a) => a.title === 'E2E 全站通知')).toBe(true);

    const auditLogs = await admin.listAuditLogs({ limit: 50 });
    expect(auditLogs.items.length).toBeGreaterThan(0);
    expect(auditLogs.items.every((log) => Boolean(log.requestId))).toBe(true);
    expect(auditLogs.items.some((log) => log.action === 'admin.user_create')).toBe(true);

    // Workspace 5: system-data
    const overview = await admin.getOverview();
    expect(overview.activeUsersCount).toBe(2);
    const health = await admin.getHealth();
    expect(health.ok).toBe(true);
    const ready = await admin.getReady();
    expect(ready.ready).toBe(true);
    const recon = await admin.getReconciliation();
    expect(recon.orphanedVerifications).toBe(0);

    const backup = await admin.exportSanitizedBackup();
    expect(AdminSanitizedBackupExportSchema.safeParse(backup).success).toBe(true);
    expect(JSON.stringify(backup)).not.toContain('passwordHash');
    expect(JSON.stringify(backup)).not.toContain('scrypt$');
    expect(JSON.stringify(backup)).not.toContain('sk-managed-admin-only-888888');
  });

  it('runs server-less Desktop ↔ Mobile WebDAV E2EE sync and transfers an encrypted .yijing v2 archive to offline Web client', async () => {
    const dir = createTempDir('yijing-e2e-serverless-');
    const davBaseUrl = 'https://dav.example.test';
    const { fetchImpl: davFetch, objects: davObjects } = createMockWebDavFetch(davBaseUrl);

    const desktopSql = createNodeSqliteExecutor(join(dir, 'desktop-dav.db'));
    const desktopRepo = new SqlLocalRepository(desktopSql.executor, { ownerId: 'local', deviceId: 'desk-dav-1' });
    await desktopRepo.init();

    const mobileSql = createNodeSqliteExecutor(join(dir, 'mobile-dav.db'));
    const mobileRepo = new SqlLocalRepository(mobileSql.executor, { ownerId: 'local', deviceId: 'mob-dav-1' });
    await mobileRepo.init();

    const davConfig = {
      provider: 'webdav' as const,
      endpointUrl: davBaseUrl,
      basePath: '/yijing-sync',
      username: 'taoist',
      password: 'app-password-secret'
    };
    const e2eePassphrase = 'Strong-WebDAV-E2EE-Passphrase-2026!';

    const desktopChart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'dav-desktop-seed',
      question: '无服务器 WebDAV E2EE 机密占问'
    });
    const ts1 = '2026-05-02T08:00:00.000Z';
    await desktopRepo.upsertReading(chartToReadingPayload(desktopChart, ts1));
    await desktopRepo.upsertVerification({
      chartId: desktopChart.chartId,
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '如期验准',
      feedbackTags: ['用神准确'],
      userNotes: 'WebDAV 加密同步验证',
      createdAt: ts1,
      updatedAt: ts1,
      deletedAt: null
    } satisfies SyncVerificationPayload);
    await desktopRepo.upsertAiConfig({
      name: '私有加密 AI',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-webdav-e2ee-private-key-9999',
      hasApiKey: true,
      model: 'deepseek-v4-pro',
      contextWindow: 1048576,
      reasoningEffort: 'auto',
      isActive: true,
      createdAt: ts1,
      updatedAt: ts1,
      deletedAt: null
    });

    const desktopCloud = new CloudSyncEngine({
      repository: desktopRepo,
      store: new WebDavSyncTransport({ config: davConfig, fetch: davFetch }),
      passphrase: e2eePassphrase,
      kdfIterations: 100000
    });
    const mobileCloud = new CloudSyncEngine({
      repository: mobileRepo,
      store: new WebDavSyncTransport({ config: davConfig, fetch: davFetch }),
      passphrase: e2eePassphrase,
      kdfIterations: 100000
    });

    const deskPush = await desktopCloud.sync();
    expect(deskPush.pushedDeltaPath).toMatch(/^deltas\/desk-dav-1-/);

    // Zero-plaintext guarantee on untrusted WebDAV storage
    const allStoredRaw = [...davObjects.values()].map((v) => v.body).join('\n');
    expect(allStoredRaw).not.toContain('无服务器 WebDAV E2EE 机密占问');
    expect(allStoredRaw).not.toContain('sk-webdav-e2ee-private-key-9999');

    // Mobile pulls encrypted delta from WebDAV and decrypts cleanly
    const mobPull = await mobileCloud.sync();
    expect(mobPull.pulledDeltas).toBe(1);
    expect((await mobileRepo.getReading(desktopChart.chartId))?.question).toBe('无服务器 WebDAV E2EE 机密占问');
    expect((await mobileRepo.getAiConfig('私有加密 AI'))?.apiKey).toBe('sk-webdav-e2ee-private-key-9999');

    // Mobile adds a second chart, exports an encrypted .yijing v2 archive, and transfers to offline Web client
    const mobileChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [4, 7],
      question: '移动端离线归档转入 Web'
    });
    await mobileRepo.upsertReading(chartToReadingPayload(mobileChart, '2026-05-02T09:00:00.000Z'));

    const archivePassphrase = 'Portable-Yijing-Archive-2026!';
    const encryptedArchive = await exportYijingArchive(mobileRepo, {
      scope: 'full',
      includeAiKeys: true,
      passphrase: archivePassphrase,
      kdfIterations: 100000
    });
    expect(encryptedArchive.format).toBe('yijing-archive-encrypted');
    expect(encryptedArchive.encrypted).toBe(true);
    const rawArchiveJson = JSON.stringify(encryptedArchive);
    expect(rawArchiveJson).not.toContain('无服务器 WebDAV E2EE 机密占问');
    expect(rawArchiveJson).not.toContain('sk-webdav-e2ee-private-key-9999');

    // Offline Web client imports encrypted .yijing v2 archive (wrong password must fail, right password succeeds)
    const offlineWeb = createWebHost({ dbName: 'e2e-offline-archive-web' });
    await expect(offlineWeb.syncBridge.importArchive(encryptedArchive, 'Wrong-Password')).rejects.toThrow();

    const imported = await offlineWeb.syncBridge.importArchive(encryptedArchive, archivePassphrase);
    expect(imported.readings).toBe(2);
    expect(imported.verifications).toBe(1);
    expect(imported.aiConfigs).toBe(1);

    const webReadings = await offlineWeb.storage.listReadings();
    expect(webReadings.total).toBe(2);
    expect(webReadings.items.map((r) => r.question)).toContain('无服务器 WebDAV E2EE 机密占问');
    expect(webReadings.items.map((r) => r.question)).toContain('移动端离线归档转入 Web');
  });

  it('serves static SPA index.html with no-cache, immutable /assets/*, blocks path traversal, and never shadows /api/* or /openapi.json', async () => {
    const dir = createTempDir('yijing-e2e-spa-');
    const distDir = join(dir, 'dist');
    const assetsDir = join(distDir, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(join(dir, 'secret.txt'), 'TOP-SECRET-OUTSIDE-DIST', 'utf8');
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body><div id="root">Yijing SPA</div></body></html>', 'utf8');
    writeFileSync(join(distDir, 'sw.js'), 'self.addEventListener("fetch", () => {});', 'utf8');
    writeFileSync(join(assetsDir, 'index-hash123.js'), 'console.log("yijing-v2");', 'utf8');

    const instance = createServerApp({
      dbPath: ':memory:',
      keyring: false,
      masterKey: 'e2e-spa-master-key-1234567890',
      adminUsername: 'admin',
      adminPassword: 'AdminPassword123!',
      rateLimit: false,
      webDistDir: distDir
    });
    cleanupCallbacks.push(() => instance.close());

    // Root and deep SPA routes serve index.html with Cache-Control: no-cache
    const rootRes = await instance.app.request('/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get('content-type')).toContain('text/html');
    expect(rootRes.headers.get('cache-control')).toBe('no-cache');
    expect(await rootRes.text()).toContain('Yijing SPA');

    const spaRouteRes = await instance.app.request('/workbench/YJ-20260501-0001');
    expect(spaRouteRes.status).toBe(200);
    expect(spaRouteRes.headers.get('cache-control')).toBe('no-cache');
    expect(await spaRouteRes.text()).toContain('Yijing SPA');

    // sw.js gets Cache-Control: no-cache
    const swRes = await instance.app.request('/sw.js');
    expect(swRes.status).toBe(200);
    expect(swRes.headers.get('cache-control')).toBe('no-cache');

    // Hashed assets under /assets/* get immutable 1-year Cache-Control
    const assetRes = await instance.app.request('/assets/index-hash123.js');
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await assetRes.text()).toContain('yijing-v2');

    // Missing /assets/* returns 404 JSON (never index.html)
    const missingAssetRes = await instance.app.request('/assets/missing-chunk.js');
    expect(missingAssetRes.status).toBe(404);
    expect(missingAssetRes.headers.get('content-type')).toContain('application/json');

    // Encoded traversal (..%2f / ..%5c) & hidden dotfile attempts are strictly blocked with 403
    for (const attackPath of ['/assets/..%2f..%2fsecret.txt', '/..%5csecret.txt', '/.env', '/%2e%2e%5csecret.txt']) {
      const res = await instance.app.request(`http://localhost${attackPath}`);
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain('TOP-SECRET-OUTSIDE-DIST');
    }
    // WHATWG-normalized dot-segment traversal paths never escape distDir or fall back to index.html
    for (const normalizedPath of ['/%2e%2e/secret.txt', '/assets/../../secret.txt']) {
      const res = await instance.app.request(`http://localhost${normalizedPath}`);
      expect([403, 404]).toContain(res.status);
      expect(await res.text()).not.toContain('TOP-SECRET-OUTSIDE-DIST');
    }

    // /api/* and /openapi.json are NEVER shadowed by SPA fallback
    const healthRes = await instance.app.request('/api/v1/system/health');
    expect(healthRes.status).toBe(200);
    expect(((await healthRes.json()) as { ok: boolean }).ok).toBe(true);

    const openApiRes = await instance.app.request('/openapi.json');
    expect(openApiRes.status).toBe(200);
    expect(((await openApiRes.json()) as { openapi: string }).openapi).toBe('3.1.0');

    const unknownApiRes = await instance.app.request('/api/v1/non-existent-route');
    expect(unknownApiRes.status).toBe(404);
    expect(unknownApiRes.headers.get('content-type')).toContain('application/json');
  });

  it('serves static files when Windows webDistDir casing differs from on-disk casing', async () => {
    if (process.platform !== 'win32') return;
    const dir = createTempDir('yijing-e2e-spa-case-');
    const distDir = join(dir, 'dist');
    mkdirSync(join(distDir, 'assets'), { recursive: true });
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>Yijing SPA</body></html>', 'utf8');
    writeFileSync(join(distDir, 'sw.js'), 'self.addEventListener("fetch", () => {});', 'utf8');
    writeFileSync(join(distDir, 'assets', 'index-hash123.js'), 'console.log("yijing-v2");', 'utf8');

    const instance = createServerApp({
      dbPath: ':memory:',
      keyring: false,
      masterKey: 'e2e-spa-master-key-1234567890',
      adminUsername: 'admin',
      adminPassword: 'AdminPassword123!',
      rateLimit: false,
      webDistDir: distDir.replace(/[A-Z]/g, (char) => char.toLowerCase())
    });
    cleanupCallbacks.push(() => instance.close());

    const swRes = await instance.app.request('/sw.js');
    expect(swRes.status).toBe(200);
    expect(swRes.headers.get('cache-control')).toBe('no-cache');
    const assetRes = await instance.app.request('/assets/index-hash123.js');
    expect(assetRes.status).toBe(200);
  });
});
