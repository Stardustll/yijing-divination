import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { divine } from '@yijing/core';
import type { AiSseEvent } from '@yijing/contracts';
import { describe, expect, it } from 'vitest';
import { MemoryLocalRepository } from '@yijing/sync';
import { createWebHost } from '../src/host/webHost';

describe('webHost (@yijing/sync + @yijing/ai + /api/v1/* parity + async AdminShell build)', () => {
  it('persists readings, verifications, AI interpretations, strategies, and plain/encrypted .yijing v2 archives', async () => {
    const host = createWebHost({ dbName: `test-db-${Date.now()}` });

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'webhost-crud-seed',
      question: '测试本地离线排盘与持久化'
    });

    // Create & Read
    const saved = await host.storage.saveReading(chart);
    expect(saved.chartId).toBe(chart.chartId);

    const listed = await host.storage.listReadings({ mode: 'liuyao', search: '离线' });
    expect(listed.total).toBe(1);
    expect(listed.items[0].chartId).toBe(chart.chartId);

    // Verification & Analytics
    const ver = await host.storage.upsertVerification(chart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '如期兑现',
      feedbackTags: ['用神准确'],
      userNotes: '离线测试通过'
    });
    expect(ver.outcome).toBe('accurate');

    const analytics = await host.storage.getAnalytics();
    expect(analytics.verifiedCount).toBe(1);
    expect(analytics.accuracyRate).toBe(1);

    // 未配置外部 AI 渠道时离线解卦必须报错并引导前往设置，不再产生模板兜底输出
    expect(await host.storage.listAiConfigs()).toEqual([]);
    expect(await host.storage.getAiStatus()).toMatchObject({
      configured: false,
      provider: null,
      model: '',
      source: 'none'
    });
    await expect(
      host.apiClient.streamInterpret({ chartId: chart.chartId, stream: true }, () => undefined)
    ).rejects.toThrow('尚未配置并激活外部 AI 服务');

    // Strategy save & rollback + custom AI config before archive export
    const v2 = await host.storage.saveStrategy({
      name: '离线调优 v2',
      patch: { liuyaoWeights: { monthWeight: 1.25 } },
      recordProposal: false
    });
    expect(v2.version).toBe(2);
    expect(v2.config.liuyaoWeights.monthWeight).toBe(1.25);

    const rolled = await host.storage.activateStrategy(1);
    expect(rolled.version).toBe(1);

    await host.storage.upsertAiConfig({
      name: '离线主力 DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-test-secret-123456',
      model: 'deepseek-v4-pro',
      isActive: false
    });

    // 1. Plaintext .yijing v2 archive export & import into fresh host
    const archive = await host.syncBridge.exportArchive({ scope: 'full', includeAiKeys: false });
    expect(archive.format).toBe('yijing-archive');
    expect(archive.schemaVersion).toBe(2);

    const host2 = createWebHost({ dbName: `test-db-import-${Date.now()}` });
    const imported = await host2.syncBridge.importArchive(archive);
    expect(imported.readings).toBe(1);
    expect(imported.verifications).toBe(1);
    expect(imported.strategies).toBe(2);
    expect(imported.aiConfigs).toBe(1);

    const restoredStrategies = await host2.storage.listStrategies();
    expect(
      restoredStrategies.some(
        (s) => s.version === 2 && s.name === '离线调优 v2' && s.config.liuyaoWeights.monthWeight === 1.25
      )
    ).toBe(true);

    const restoredAiConfigs = await host2.storage.listAiConfigs();
    expect(
      restoredAiConfigs.some(
        (c) => c.name === '离线主力 DeepSeek' && c.provider === 'deepseek' && c.model === 'deepseek-v4-pro'
      )
    ).toBe(true);

    // 2. Password-encrypted .yijing v2 archive round-trip via @yijing/sync
    const encArchive = await host.syncBridge.exportArchive({
      scope: 'full',
      includeAiKeys: true,
      passphrase: 'Web-Archive-Secret-2026!'
    });
    expect(encArchive.format).toBe('yijing-archive-encrypted');
    expect(encArchive.encrypted).toBe(true);
    expect(JSON.stringify(encArchive)).not.toContain('sk-test-secret-123456');

    const host3 = createWebHost({ dbName: `test-db-enc-${Date.now()}` });
    const importedEnc = await host3.syncBridge.importArchive(encArchive, 'Web-Archive-Secret-2026!');
    expect(importedEnc.readings).toBe(1);
    expect(importedEnc.aiConfigs).toBe(1);

    // Soft Delete
    await host.storage.deleteReading(chart.chartId);
    const afterDelete = await host.storage.listReadings();
    expect(afterDelete.total).toBe(0);
  });

  it('streams external OpenAI-compatible SSE via real @yijing/ai createFetchTransport across arbitrary chunk & UTF-8 boundaries', async () => {
    const encoder = new TextEncoder();
    const sseLine1 = 'data: {"choices":[{"delta":{"reasoning_content":"先观世应与月建"}}]}\n';
    const sseLine2 = 'data: {"choices":[{"delta":{"content":"乾卦刚健中正，"}}]}\n';
    const sseLine3 = 'data: {"choices":[{"delta":{"content":"宜守正笃行。"}}]}'; // intentionally no trailing newline
    const rawBytes = encoder.encode(`${sseLine1}${sseLine2}${sseLine3}`);

    const slices = [
      rawBytes.slice(0, 27),
      rawBytes.slice(27, 62),
      rawBytes.slice(62, 108),
      rawBytes.slice(108)
    ];

    const mockFetch: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const chunk of slices) controller.enqueue(chunk);
            controller.close();
          }
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );

    const host = createWebHost({
      dbName: `test-db-sse-${Date.now()}`,
      fetchImpl: mockFetch
    });

    await host.storage.upsertAiConfig({
      name: '直连测试模型',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-split-chunk-key',
      model: 'deepseek-v4-pro',
      isActive: true
    });

    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'sse-chunk-test',
      question: '测试跨块 SSE 缓冲'
    });
    await host.storage.saveReading(chart);

    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true },
      (ev) => events.push(ev)
    );

    const reasoning = events.filter((e) => e.type === 'reasoning').map((e) => e.text).join('');
    const content = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
    const doneEvent = events.find((e) => e.type === 'done');

    expect(reasoning).toBe('先观世应与月建');
    expect(content).toBe('乾卦刚健中正，宜守正笃行。');
    expect(doneEvent).toMatchObject({
      type: 'done',
      interpretation: '乾卦刚健中正，宜守正笃行。',
      provider: 'deepseek',
      model: 'deepseek-v4-pro'
    });

    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail?.interpretations).toHaveLength(1);
    expect(detail?.interpretations[0].content).toBe('乾卦刚健中正，宜守正笃行。');
  });

  it('routes all auth, system, and 5 consolidated admin workspace requests to exact apps/server /api/v1/* endpoints', async () => {
    const called: Array<{ method: string; path: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? 'GET').toUpperCase();
      called.push({ method, path: `${url.pathname}${url.search}` });

      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });

      if (url.pathname === '/api/v1/auth/me') return json({ ok: true, user: null, accessPass: null, policy: null });
      if (url.pathname === '/api/v1/system/announcements') return json({ ok: true, items: [] });
      if (url.pathname === '/api/v1/auth/policy') return json({ ok: true, policy: null, invitePreview: { valid: true } });
      if (url.pathname === '/api/v1/auth/profile') return json({ ok: true, user: { id: 'u1', username: 'u1' } });
      if (url.pathname === '/api/v1/auth/sessions') return json({ ok: true, items: [] });
      if (url.pathname === '/api/v1/admin/system-data/overview') return json({ ok: true, overview: { totalUsers: 1 } });
      if (url.pathname === '/api/v1/admin/users-access/users') return json({ ok: true, items: [], total: 0 });
      if (url.pathname === '/api/v1/admin/users-access/policy') return json({ ok: true, policy: { registrationMode: 'open' } });
      if (url.pathname === '/api/v1/admin/users-access/invites') return json({ ok: true, items: [] });
      if (url.pathname === '/api/v1/admin/users-access/access-codes') return json({ ok: true, items: [] });
      if (url.pathname === '/api/v1/admin/users-access/guest-sessions') return json({ ok: true, items: [] });
      if (url.pathname === '/api/v1/admin/managed-ai/configs') return json({ ok: true, items: [] });
      if (url.pathname === '/api/v1/admin/managed-ai/policy') return json({ ok: true, policy: { enabled: true } });
      if (url.pathname === '/api/v1/admin/managed-ai/stats') return json({ ok: true, stats: { callsToday: 0 } });
      if (url.pathname === '/api/v1/admin/strategy-cohort/analytics') return json({ ok: true, verifiedCount: 0 });
      if (url.pathname === '/api/v1/admin/announcements-audit/announcements') return json({ ok: true, items: [] });
      if (url.pathname === '/api/v1/admin/announcements-audit/audit-logs') return json({ ok: true, items: [], total: 0 });
      if (url.pathname === '/api/v1/system/health') return json({ ok: true, status: 'healthy' });
      if (url.pathname === '/api/v1/system/ready') return json({ ok: true, ready: true });
      if (url.pathname === '/api/v1/admin/system-data/reconciliation') return json({ ok: true, reconciliation: { totalUsers: 1 } });
      if (url.pathname === '/api/v1/admin/system-data/backup') return json({ format: 'yijing-admin-backup', schemaVersion: 2 });
      return json({ ok: true });
    };

    const host = createWebHost({
      dbName: `test-routes-${Date.now()}`,
      initialServerUrl: 'http://127.0.0.1:3864',
      fetchImpl: mockFetch
    });

    await host.apiClient.getAuthState();
    await host.apiClient.verifyInviteCode('YJ-TEST');
    await host.apiClient.updateProfile({ displayName: '测试' });
    await host.apiClient.listSessions();
    const admin = host.apiClient.admin!;
    await admin.getOverview();
    await admin.listUsers();
    await admin.getAuthPolicy();
    await admin.listInvitations();
    await admin.listAccessCodes();
    await admin.listAccessCodeSessions();
    await admin.listManagedAiConfigs();
    await admin.getAiPolicy();
    await admin.getManagedAiStats();
    await admin.getCohortAnalytics();
    await admin.listAnnouncements();
    await admin.listAuditLogs();
    await admin.getHealth();
    await admin.getReady();
    await admin.getReconciliation();
    await admin.exportSanitizedBackup();

    expect(called).toEqual(
      expect.arrayContaining([
        { method: 'GET', path: '/api/v1/auth/me' },
        { method: 'GET', path: '/api/v1/system/announcements' },
        { method: 'GET', path: '/api/v1/auth/policy?invite=YJ-TEST' },
        { method: 'PUT', path: '/api/v1/auth/profile' },
        { method: 'GET', path: '/api/v1/auth/sessions' },
        { method: 'GET', path: '/api/v1/admin/system-data/overview' },
        { method: 'GET', path: '/api/v1/admin/users-access/users' },
        { method: 'GET', path: '/api/v1/admin/users-access/policy' },
        { method: 'GET', path: '/api/v1/admin/users-access/invites' },
        { method: 'GET', path: '/api/v1/admin/users-access/access-codes' },
        { method: 'GET', path: '/api/v1/admin/users-access/guest-sessions' },
        { method: 'GET', path: '/api/v1/admin/managed-ai/configs' },
        { method: 'GET', path: '/api/v1/admin/managed-ai/policy' },
        { method: 'GET', path: '/api/v1/admin/managed-ai/stats' },
        { method: 'POST', path: '/api/v1/admin/strategy-cohort/analytics' },
        { method: 'GET', path: '/api/v1/admin/announcements-audit/announcements' },
        { method: 'GET', path: '/api/v1/admin/announcements-audit/audit-logs' },
        { method: 'GET', path: '/api/v1/system/health' },
        { method: 'GET', path: '/api/v1/system/ready' },
        { method: 'GET', path: '/api/v1/admin/system-data/reconciliation' },
        { method: 'GET', path: '/api/v1/admin/system-data/backup' }
      ])
    );
  });

  it('verifies Vite production build splits admin workspaces into a separate async chunk and ships clean sw.js', () => {
    const distDir = resolve(process.cwd(), 'dist');
    expect(existsSync(distDir)).toBe(true);
    expect(existsSync(resolve(distDir, 'index.html'))).toBe(true);
    expect(existsSync(resolve(distDir, 'manifest.webmanifest'))).toBe(true);
    expect(existsSync(resolve(distDir, 'icon.svg'))).toBe(true);

    // 验证 sw.js 存在且绝不缓存 /api/ 动态端点
    const swPath = resolve(distDir, 'sw.js');
    expect(existsSync(swPath)).toBe(true);
    const swCode = readFileSync(swPath, 'utf8');
    expect(swCode).toContain("url.pathname.startsWith('/api/')");
    expect(swCode).not.toContain("caches.addAll(['/api");

    // 验证 dist/assets/ 中存在独立异步 admin chunk 且主入口不静态引入管理工作区代码
    const assetsDir = resolve(distDir, 'assets');
    const assetFiles = readdirSync(assetsDir);
    const jsFiles = assetFiles.filter((f) => f.endsWith('.js'));

    const adminChunk = jsFiles.find((f) => /AdminShell|admin/i.test(f));
    expect(adminChunk).toBeDefined();

    const adminChunkContent = readFileSync(resolve(assetsDir, adminChunk!), 'utf8');
    expect(adminChunkContent).toContain('RESTORE_CONFIRMED');

    const entryChunk = jsFiles.find((f) => f.startsWith('index-'));
    expect(entryChunk).toBeDefined();
    const entryContent = readFileSync(resolve(assetsDir, entryChunk!), 'utf8');
    // 主入口仅通过动态 import() 引用异步 admin chunk，绝不静态 import，也不内联管理确认码
    expect(entryContent).not.toContain('RESTORE_CONFIRMED');
    expect(entryContent).not.toMatch(new RegExp(`from\\s*["']\\.\\/${adminChunk!.replace('.', '\\.')}["']`));

    // 确认 index.html 不对异步 admin chunk 发出静态 <link rel="modulepreload">
    const indexHtml = readFileSync(resolve(distDir, 'index.html'), 'utf8');
    expect(indexHtml).not.toContain(adminChunk!);
  });

  it('auto-detects same-origin backend when enabled, stays offline on 404, and always calls logout for cookie sessions', async () => {
    const calledUrls: string[] = [];
    const expectedOrigin = window.location.origin.replace(/\/+$/, '');

    const onlineFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/api/v1/system/health')) {
        return new Response(JSON.stringify({ ok: true, service: 'yijing-divination', version: '2.0.0' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.endsWith('/api/v1/auth/me')) {
        return new Response(JSON.stringify({ user: null, accessPass: null, policy: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.endsWith('/api/v1/auth/policy') || url.endsWith('/api/v1/system/announcements')) {
        return new Response(JSON.stringify({ policy: null, items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const onlineHost = createWebHost({
      dbName: `test-auto-online-${Date.now()}`,
      autoDetectSameOrigin: true,
      fetchImpl: onlineFetch
    });

    const syncStatus = await onlineHost.syncBridge.getStatus();
    expect(syncStatus.mode).toBe('server');
    expect(syncStatus.serverUrl).toBe(expectedOrigin);

    const authState = await onlineHost.apiClient.getAuthState();
    expect(authState.connected).toBe(true);
    expect(authState.serverUrl).toBe(expectedOrigin);

    // Cookie-only session (no in-memory bearerToken) must still call /api/v1/auth/logout
    await onlineHost.apiClient.logout();
    expect(calledUrls).toContain(`POST ${expectedOrigin}/api/v1/auth/logout`);
    expect(calledUrls).toContain(`POST ${expectedOrigin}/api/v1/auth/access-code/logout`);

    // Static CDN hosting (health endpoint returns 404) stays cleanly in offline mode
    const offlineHost = createWebHost({
      dbName: `test-auto-offline-${Date.now()}`,
      autoDetectSameOrigin: true,
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });
    const offlineStatus = await offlineHost.syncBridge.getStatus();
    expect(offlineStatus.mode).toBe('offline');
    expect(offlineStatus.serverUrl).toBeNull();
    expect((await offlineHost.apiClient.getAuthState()).connected).toBe(false);
  });
  it('falls back to defaultServerUrl only when no persisted target, same-origin backend, or manual disconnect exists', async () => {
    const expectedOrigin = window.location.origin.replace(/\/+$/, '');

    // ① 有持久化 targetConfig 时忽略 defaultServerUrl
    const persistedRepo = new MemoryLocalRepository({ ownerId: 'local' });
    await persistedRepo.init();
    await persistedRepo.updateSyncState({
      targetConfig: { provider: 'server', serverUrl: 'https://persisted.example.com', includeAiKeys: true }
    });
    const persistedHost = createWebHost({
      repository: persistedRepo,
      defaultServerUrl: 'https://default.example.com',
      fetchImpl: async () => new Response('{}', { status: 200 })
    });
    expect((await persistedHost.syncBridge.getStatus()).serverUrl).toBe('https://persisted.example.com');

    // ② 同源后端可达时忽略 defaultServerUrl（须开启 autoDetectSameOrigin）
    const originHost = createWebHost({
      dbName: `test-default-origin-${Date.now()}`,
      autoDetectSameOrigin: true,
      defaultServerUrl: 'https://default.example.com',
      fetchImpl: async () => new Response(JSON.stringify({ ok: true, service: 'yijing-divination', runtimeMode: 'web-server' }), { status: 200 })
    });
    expect((await originHost.syncBridge.getStatus()).serverUrl).toBe(expectedOrigin);

    // ③ 无持久化、同源不可达时使用 defaultServerUrl
    const fallbackHost = createWebHost({
      dbName: `test-default-fallback-${Date.now()}`,
      defaultServerUrl: 'https://default.example.com',
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });
    expect((await fallbackHost.syncBridge.getStatus()).serverUrl).toBe('https://default.example.com');

    // ④ 主动断开后防回弹
    await fallbackHost.syncBridge.setServerUrl(null);
    expect((await fallbackHost.syncBridge.getStatus()).serverUrl).toBeNull();
    const reboundHost = createWebHost({
      dbName: `test-default-rebound-${Date.now()}`,
      defaultServerUrl: 'https://default.example.com',
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });
    expect((await reboundHost.syncBridge.getStatus()).serverUrl).toBeNull();

    // ⑤ 再次配置后清除防回弹标记，defaultServerUrl 恢复生效
    await reboundHost.syncBridge.setServerUrl('https://custom.example.com');
    expect((await reboundHost.syncBridge.getStatus()).serverUrl).toBe('https://custom.example.com');
    const reboundHost2 = createWebHost({
      dbName: `test-default-rebound2-${Date.now()}`,
      defaultServerUrl: 'https://default.example.com',
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });
    expect((await reboundHost2.syncBridge.getStatus()).serverUrl).toBe('https://default.example.com');
  });

  it('silently ignores invalid defaultServerUrl without throwing', async () => {
    // 非 URL 字符串
    const hostBad1 = createWebHost({
      dbName: `test-bad-url-${Date.now()}`,
      defaultServerUrl: 'not-a-url',
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });
    expect((await hostBad1.syncBridge.getStatus()).serverUrl).toBeNull();

    // 公网 HTTP（非 HTTPS）
    const hostBad2 = createWebHost({
      dbName: `test-bad-http-${Date.now()}`,
      defaultServerUrl: 'http://public.example.com',
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });
    expect((await hostBad2.syncBridge.getStatus()).serverUrl).toBeNull();
  });
});

