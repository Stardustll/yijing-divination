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
      model: 'deepseek-reasoner',
      isActive: false
    });

    // .yijing v2 archive export & import into a fresh host (verifying strategies & aiConfigs persist!)
    const archive = await host.syncBridge.exportArchive({ scope: 'full', includeAiKeys: false });
    expect(archive.format).toBe('yijing-archive');
    expect(archive.schemaVersion).toBe(2);

    const host2 = createWebHost({ dbName: `test-db-import-${Date.now()}` });
    const imported = await host2.syncBridge.importArchive(archive);
    expect(imported.readings).toBe(1);
    expect(imported.verifications).toBe(1);
    expect(imported.strategies).toBe(2);
    expect(imported.aiConfigs).toBe(2);

    const restoredStrategies = await host2.storage.listStrategies();
    expect(restoredStrategies.some((s) => s.version === 2 && s.name === '离线调优 v2' && s.config.liuyaoWeights.monthWeight === 1.25)).toBe(true);

    const restoredAiConfigs = await host2.storage.listAiConfigs();
    expect(restoredAiConfigs.some((c) => c.name === '离线主力 DeepSeek' && c.provider === 'deepseek' && c.model === 'deepseek-reasoner')).toBe(true);

    // Soft Delete
    await host.storage.deleteReading(chart.chartId);
    const afterDelete = await host.storage.listReadings();
    expect(afterDelete.total).toBe(0);
  });

  it('parses direct-fetch OpenAI-compatible SSE streams accurately across arbitrary chunk and UTF-8 boundaries', async () => {
    const encoder = new TextEncoder();
    const sseLine1 = 'data: {"choices":[{"delta":{"reasoning_content":"先观世应与月建"}}]}\n';
    const sseLine2 = 'data: {"choices":[{"delta":{"content":"乾卦刚健中正，"}}]}\n';
    const sseLine3 = 'data: {"choices":[{"delta":{"content":"宜守正笃行。"}}]}'; // intentionally no trailing newline
    const rawBytes = encoder.encode(`${sseLine1}${sseLine2}${sseLine3}`);

    // Split right through JSON strings and multi-byte UTF-8 sequences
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
      model: 'deepseek-reasoner',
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
      { chartId: chart.chartId, stream: true, allowLocalFallback: false },
      (ev) => events.push(ev)
    );

    const reasoning = events.filter((e) => e.type === 'reasoning').map((e) => e.text).join('');
    const content = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
    const doneEvent = events.find((e) => e.type === 'done');

    expect(reasoning).toBe('先观世应与月建');
    expect(content).toBe('乾卦刚健中正，宜守正笃行。');
    expect(doneEvent?.type === 'done' && doneEvent.usedFallback).toBe(false);

    const detail = await host.storage.getReadingDetail(chart.chartId);
    expect(detail?.interpretations).toHaveLength(1);
    expect(detail?.interpretations[0].content).toBe('乾卦刚健中正，宜守正笃行。');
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
