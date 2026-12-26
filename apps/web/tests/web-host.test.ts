import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { divine } from '@yijing/core';
import type { AiSseEvent } from '@yijing/contracts';
import { describe, expect, it } from 'vitest';
import { createWebHost } from '../src/host/webHost';

describe('webHost offline CRUD & PWA/chunk build smoke tests', () => {
  it('persists readings, verifications, AI interpretations, strategies, and .yijing archive round-trip offline', async () => {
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

    // Offline AI streaming (local classical engine)
    const events: AiSseEvent[] = [];
    await host.apiClient.streamInterpret(
      { chartId: chart.chartId, stream: true, allowLocalFallback: true },
      (ev) => events.push(ev)
    );
    expect(events.some((e) => e.type === 'meta')).toBe(true);
    expect(events.some((e) => e.type === 'delta')).toBe(true);
    expect(events.some((e) => e.type === 'done')).toBe(true);

    // Strategy save & rollback
    const v2 = await host.storage.saveStrategy({
      name: '离线调优 v2',
      patch: { liuyaoWeights: { monthWeight: 1.25 } },
      recordProposal: false
    });
    expect(v2.version).toBe(2);
    expect(v2.config.liuyaoWeights.monthWeight).toBe(1.25);

    const rolled = await host.storage.activateStrategy(1);
    expect(rolled.version).toBe(1);

    // .yijing v2 archive export & import into a fresh host
    const archive = await host.syncBridge.exportArchive({ scope: 'full', includeAiKeys: false });
    expect(archive.format).toBe('yijing-archive');
    expect(archive.schemaVersion).toBe(2);

    const host2 = createWebHost({ dbName: `test-db-import-${Date.now()}` });
    const imported = await host2.syncBridge.importArchive(archive);
    expect(imported.readings).toBe(1);
    expect(imported.verifications).toBe(1);

    // Soft Delete
    await host.storage.deleteReading(chart.chartId);
    const afterDelete = await host.storage.listReadings();
    expect(afterDelete.total).toBe(0);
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
    expect(swCode).not.toContain('caches.addAll([\'/api');

    // 验证 dist/assets/ 中存在独立异步 admin chunk 且主入口不静态引入管理工作区代码
    const assetsDir = resolve(distDir, 'assets');
    const assetFiles = readdirSync(assetsDir);
    const jsFiles = assetFiles.filter((f) => f.endsWith('.js'));

    const adminChunk = jsFiles.find((f) => /AdminShell|admin/i.test(f));
    expect(adminChunk).toBeDefined();

    const adminChunkContent = readFileSync(resolve(assetsDir, adminChunk!), 'utf8');
    expect(adminChunkContent).toContain('RESTORE_CONFIRMED');
    expect(adminChunkContent).toContain('IMPORT_LEGACY_V1_CONFIRMED');

    const entryChunk = jsFiles.find((f) => f.startsWith('index-'));
    expect(entryChunk).toBeDefined();
    const entryContent = readFileSync(resolve(assetsDir, entryChunk!), 'utf8');
    // 主入口仅通过动态 import() 引用异步 admin chunk，绝不静态 import，也不内联管理确认码
    expect(entryContent).not.toContain('RESTORE_CONFIRMED');
    expect(entryContent).not.toContain('IMPORT_LEGACY_V1_CONFIRMED');
    expect(entryContent).not.toMatch(new RegExp(`from\\s*["']\\.\\/${adminChunk!.replace('.', '\\.')}["']`));

    // 确认 index.html 不对异步 admin chunk 发出静态 <link rel="modulepreload">
    const indexHtml = readFileSync(resolve(distDir, 'index.html'), 'utf8');
    expect(indexHtml).not.toContain(adminChunk!);
  });
});
