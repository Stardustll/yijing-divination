import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LedgerView } from '../src/core-views/LedgerView';
import { LibraryView } from '../src/core-views/LibraryView';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';
import {
  buildChartShareCardSvg,
  readSvgDimensions,
  renderChartCardPngBlob
} from '../src/lib/chartCardExport';

describe('Feature Batch 2 UI & Host enhancements', () => {
  it('LibraryView shows matching personal readings and triggers onCastFromHexagram with 6 lines', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const qianChart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 7, 7, 7, 7, 7],
      question: '乾卦典籍联动测试'
    });
    await host.storage.saveReading(qianChart);

    const onOpenReading = vi.fn();
    const onCastFromHexagram = vi.fn();

    render(
      <ThemeProvider>
        <ToastProvider>
          <LibraryView
            host={host}
            initialHexagramNumber={1}
            onOpenReading={onOpenReading}
            onCastFromHexagram={onCastFromHexagram}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/我的此卦记录/)).toBeInTheDocument();
      expect(screen.getByText('乾卦典籍联动测试')).toBeInTheDocument();
    });

    await user.click(screen.getByText('乾卦典籍联动测试'));
    await waitFor(() => {
      expect(onOpenReading).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByRole('button', { name: '以此卦进入古例排盘' }));
    expect(onCastFromHexagram).toHaveBeenCalledWith([7, 7, 7, 7, 7, 7], '乾为天');
  });

  it('WorkbenchView shows same-school verified reference cases, toggles star, and builds themed card SVG', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const current = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 7, 7, 7, 7, 7],
      question: '当前占问'
    });
    const pastSameSchool = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 7, 7, 7, 7, 7],
      question: '往昔同派乾卦已验案'
    });
    const pastOtherSchool = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [1, 1, 1],
      question: '异派梅花不应混入'
    });
    await host.storage.saveReading(current);
    await host.storage.saveReading(pastSameSchool);
    await host.storage.saveReading(pastOtherSchool);
    await host.storage.upsertVerification(pastSameSchool.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '应验',
      feedbackTags: [],
      userNotes: ''
    });
    await host.storage.upsertVerification(pastOtherSchool.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '应验',
      feedbackTags: [],
      userNotes: ''
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={host} chart={current} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/同派旧案参照/)).toBeInTheDocument();
      expect(screen.getByText(/往昔同派乾卦已验案/)).toBeInTheDocument();
      expect(screen.queryByText(/异派梅花不应混入/)).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '收藏该卦' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '取消收藏' })).toHaveAttribute('aria-pressed', 'true');
    });

    const svg = buildChartShareCardSvg(current, null, {
      canvas: 'Canvas',
      panel: 'Canvas',
      inkPrimary: 'CanvasText',
      inkSecondary: 'GrayText',
      accentPrimary: 'Highlight',
      borderStrong: 'GrayText'
    });
    expect(svg).toContain('<svg');
    expect(svg).toContain(current.chartId);
    expect(svg).toContain('乾为天');
    expect(svg).toContain('Noto Serif SC');
    expect(svg).toContain('PingFang SC');
  });

  it('renderChartCardPngBlob rasterizes at >=3x high resolution and scales root SVG dimensions', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 7, 7, 7, 7, 7],
      question: '高清导出测试'
    });
    const svg = buildChartShareCardSvg(chart, null);
    expect(svg).toContain('width="760" height="460" viewBox="0 0 760 460"');

    const capturedSvgBlobs: Blob[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const origImage = globalThis.Image;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;

    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) capturedSvgBlobs.push(blob);
      return 'blob:mock-svg';
    });
    URL.revokeObjectURL = vi.fn();

    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;

    const mockCtx = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      drawImage: vi.fn()
    };
    const canvasDims: { width: number; height: number }[] = [];
    HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement) {
      canvasDims.push({ width: this.width, height: this.height });
      return mockCtx as unknown as CanvasRenderingContext2D;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = vi.fn(function (this: HTMLCanvasElement, cb: BlobCallback) {
      cb(new Blob(['png'], { type: 'image/png' }));
    });

    try {
      const blob = await renderChartCardPngBlob(svg);
      expect(blob?.type).toBe('image/png');
      expect(canvasDims[0]).toEqual({ width: 2280, height: 1380 });
      expect(mockCtx.imageSmoothingEnabled).toBe(true);
      expect(mockCtx.imageSmoothingQuality).toBe('high');
      expect(mockCtx.drawImage).toHaveBeenCalledWith(expect.any(MockImage), 0, 0, 2280, 1380);

      const scaledSvg = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error ?? new Error('read failed'));
        reader.readAsText(capturedSvgBlobs[0]!);
      });
      expect(scaledSvg).toContain('width="2280"');
      expect(scaledSvg).toContain('height="1380"');
      expect(scaledSvg).toContain('viewBox="0 0 760 460"');
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-svg');

      // 支持显式 scale 参数覆盖
      canvasDims.length = 0;
      await renderChartCardPngBlob(svg, 4);
      expect(canvasDims[0]).toEqual({ width: 3040, height: 1840 });
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      globalThis.Image = origImage;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toBlob = origToBlob;
    }
  });

  it('builds strictly isolated full vertical share SVG for liuyao, meihua and zhouyi with XML-escaped AI summary', () => {
    const liuyaoChart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [9, 8, 7, 8, 7, 6],
      question: '事业 & 晋升 <测试>',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    const liuyaoFull = buildChartShareCardSvg(liuyaoChart, null, undefined, {
      layout: 'full',
      includeAiSummary: true,
      aiSummaryText: '## 研判结论\n**偏吉**：注意 `节点` & <风险> "审慎"'
    });
    const lyDims = readSvgDimensions(liuyaoFull);
    expect(lyDims.width).toBe(820);
    expect(lyDims.height).toBeGreaterThan(600);
    expect(liuyaoFull).toContain('六亲纳甲');
    expect(liuyaoFull).toContain('旺衰');
    expect(liuyaoFull).toContain('AI 解卦摘要');
    expect(liuyaoFull).toContain('偏吉：注意 节点 &amp; &lt;风险&gt; &quot;审慎&quot;');
    expect(liuyaoFull).not.toContain('<风险>');

    // 梅花易数长图严禁出现任何六爻术语
    const meihuaChart = divine({
      mode: 'meihua',
      method: 'numbers',
      numbers: [1, 1, 1],
      question: '乾坤无互测试',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    const meihuaFull = buildChartShareCardSvg(meihuaChart, null, undefined, {
      layout: 'full'
    });
    expect(readSvgDimensions(meihuaFull).width).toBe(820);
    expect(meihuaFull).toContain('三段体用生克');
    for (const forbidden of ['纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破']) {
      expect(meihuaFull).not.toContain(forbidden);
    }

    // 周易古筮长图严禁混入六爻术语
    const zhouyiChart = divine({
      mode: 'zhouyi',
      method: 'manual',
      lines: [7, 8, 9, 8, 7, 8],
      question: '周易变占测试',
      datetime: '2025-06-02T10:00:00+08:00'
    });
    const zhouyiFull = buildChartShareCardSvg(zhouyiChart, null, undefined, {
      layout: 'full'
    });
    expect(readSvgDimensions(zhouyiFull).width).toBe(820);
    expect(zhouyiFull).toContain('变占法则');
    expect(zhouyiFull).toContain('主占经传');
    for (const forbidden of ['纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破']) {
      expect(zhouyiFull).not.toContain(forbidden);
    }
  });

  it('opens ChartExportDialog from WorkbenchView, toggles full layout and AI summary, and exports', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [9, 7, 7, 7, 7, 7],
      question: '导出弹窗交互验证'
    });
    const exportFile = vi.fn().mockResolvedValue(true);
    const host = createMemoryHost({ initialCharts: [chart] });
    const hostWithExport = { ...host, exportFile };
    await host.storage.appendInterpretation({
      clientUid: 'exp-ai-1',
      chartId: chart.chartId,
      role: 'assistant',
      content: '## 结语\n**趋势向好**，宜顺势而为。',
      providerName: 'Test AI',
      model: 'test-model',
      strategyVersionId: null,
      promptSnapshot: null,
      usage: null,
      createdAt: '2025-06-02T10:01:00.000Z'
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <WorkbenchView host={hostWithExport} chart={chart} onGoCast={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: '导出图片' }));
    expect(await screen.findByText('导出高清排盘分享图')).toBeInTheDocument();
    expect(screen.getByTestId('export-pixel-size')).toHaveTextContent('2280 × 1380 px');

    // 切换到完整排盘长图：宽度按 3x 变为 2460 px
    await user.click(screen.getByRole('button', { name: '完整排盘长图' }));
    expect(screen.getByTestId('export-pixel-size')).toHaveTextContent(/2460 × \d+ px/);

    // 启用 AI 摘要后高度增长并包含编码后的摘要文本
    const beforeSize = screen.getByTestId('export-pixel-size').textContent ?? '';
    const aiSwitch = await screen.findByRole('switch', { name: '附带最近一轮 AI 解卦摘要' });
    await user.click(aiSwitch);
    expect(screen.getByTestId('export-pixel-size').textContent).not.toBe(beforeSize);

    // 验卦开关无结论时保持禁用
    expect(screen.getByRole('switch', { name: '显示验卦印章' })).toBeDisabled();

    // 预览 img 使用安全 data URI
    const previewImg = screen.getByRole('img', { name: /排盘分享图预览/ });
    expect(previewImg.getAttribute('src')).toContain('data:image/svg+xml;charset=utf-8,');

    // 点击下载 SVG 走宿主 exportFile
    await user.click(screen.getByRole('button', { name: '下载 SVG' }));
    await waitFor(() => {
      expect(exportFile).toHaveBeenCalledWith(
        `${chart.chartId}-full.svg`,
        expect.stringContaining('趋势向好'),
        'image/svg+xml;charset=utf-8'
      );
    });
  });

  it('LedgerView supports star/tag/due-reminder filters and batch delete', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const r1 = divine({ mode: 'liuyao', method: 'coins', seed: 'fb2-1', question: '收藏测试卦' });
    const r2 = divine({ mode: 'meihua', method: 'numbers', numbers: [2, 5, 1], question: '普通待验卦' });
    await host.storage.saveReading(r1);
    await host.storage.saveReading(r2);
    await host.storage.updateReadingMeta(r1.chartId, {
      starred: true,
      tags: ['事业重点'],
      remindAt: '2020-01-01'
    });

    const { container } = render(
      <ThemeProvider>
        <ToastProvider>
          <LedgerView host={host} onOpenReading={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      const list = container.querySelector('[data-ledger-view]') as HTMLElement;
      expect(list).not.toBeNull();
      expect(within(list).getByText(/收藏测试卦/)).toBeInTheDocument();
      expect(within(list).getByText(/普通待验卦/)).toBeInTheDocument();
      expect(within(list).getByText('#事业重点')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '仅看收藏' }));
    await waitFor(() => {
      const list = container.querySelector('[data-ledger-view]') as HTMLElement;
      expect(within(list).getByText(/收藏测试卦/)).toBeInTheDocument();
      expect(within(list).queryByText(/普通待验卦/)).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '仅看收藏' }));
    await user.click(screen.getByRole('button', { name: /到期复盘/ }));
    await waitFor(() => {
      const list = container.querySelector('[data-ledger-view]') as HTMLElement;
      expect(within(list).getByText(/收藏测试卦/)).toBeInTheDocument();
      expect(within(list).queryByText(/普通待验卦/)).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /到期复盘/ }));
    await user.click(screen.getByRole('button', { name: '批量管理' }));
    await user.click(screen.getByRole('button', { name: '全选当前页' }));
    await user.click(screen.getByRole('button', { name: '批量删除' }));
    await user.click(screen.getByRole('button', { name: '确认批量删除' }));
    await waitFor(async () => {
      expect((await host.storage.listReadings()).total).toBe(0);
    });
  });
});
