import type { VerificationRecord } from '@yijing/contracts';
import type { ChartResult } from '@yijing/core';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Switch,
  useToast
} from '@yijing/ui';
import { Download, FileCode2, Image as ImageIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import type { AppHostAdapter } from '../host/types';
import { triggerBrowserDownload } from '../lib/archive';
import {
  buildChartShareCardSvg,
  getDefaultExportScale,
  readSvgDimensions,
  renderChartCardPngBlob,
  type ChartShareCardLayout
} from '../lib/chartCardExport';

/** ChartExportDialog 排盘分享图导出弹窗属性。 */
export interface ChartExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chart: ChartResult;
  verification?: VerificationRecord | null;
  latestAiSummary?: string | null;
  host: AppHostAdapter;
}

/**
 * 双规格高清排盘分享图导出弹窗：支持切换「精简横卡」与「完整排盘长图」、
 * 可选附带最近一轮 AI 解卦摘要与验卦印章、实时预览 SVG 并下载 3x 高清 PNG（失败回退 SVG）。
 *
 * @param props 弹窗显隐控制、排盘结果、验卦与 AI 摘要
 * @returns 导出分享图模态对话框
 */
export function ChartExportDialog({
  open,
  onOpenChange,
  chart,
  verification = null,
  latestAiSummary = null,
  host
}: ChartExportDialogProps) {
  const { toast } = useToast();
  const [layout, setLayout] = useState<ChartShareCardLayout>('compact');
  const [includeAiSummary, setIncludeAiSummary] = useState(false);
  const [includeVerification, setIncludeVerification] = useState(true);
  const [exporting, setExporting] = useState(false);
  const aiSwitchId = useId();
  const verifySwitchId = useId();

  const hasAiSummary = Boolean(latestAiSummary?.trim());
  const hasVerification = Boolean(verification && verification.outcome !== 'pending');
  const exportScale = getDefaultExportScale();

  const svgText = useMemo(
    () =>
      buildChartShareCardSvg(chart, verification, undefined, {
        layout,
        includeAiSummary: hasAiSummary && includeAiSummary,
        aiSummaryText: latestAiSummary ?? undefined,
        includeVerification: hasVerification && includeVerification
      }),
    [chart, verification, layout, hasAiSummary, includeAiSummary, latestAiSummary, hasVerification, includeVerification]
  );

  const dims = useMemo(() => readSvgDimensions(svgText), [svgText]);
  const previewSrc = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`,
    [svgText]
  );

  const filenameBase = `${chart.chartId}-${layout === 'full' ? 'full' : 'card'}`;

  const handleDownloadSvg = async () => {
    const filename = `${filenameBase}.svg`;
    const mimeType = 'image/svg+xml;charset=utf-8';
    const handled = host.exportFile ? await host.exportFile(filename, svgText, mimeType) : false;
    if (!handled) {
      triggerBrowserDownload(filename, svgText, mimeType);
    }
    toast({ title: '矢量 SVG 分享图已导出', tone: 'good' });
  };

  const handleDownloadPng = async () => {
    setExporting(true);
    try {
      const pngBlob = await renderChartCardPngBlob(svgText, exportScale);
      if (pngBlob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(pngBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${filenameBase}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast({
          title: `高清 PNG 已导出（${Math.round(dims.width * exportScale)}×${Math.round(dims.height * exportScale)}）`,
          tone: 'good'
        });
        return;
      }
      await handleDownloadSvg();
    } finally {
      setExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>导出高清排盘分享图</DialogTitle>
          <DialogDescription>
            自动复用当前主题配色与字体变量，默认按 {exportScale}x 超清分辨率导出 PNG。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap items-center gap-1 rounded-[var(--radius-control)] border border-border-subtle bg-surface-rail p-1">
              <button
                type="button"
                aria-pressed={layout === 'compact'}
                data-export-layout="compact"
                onClick={() => setLayout('compact')}
                className={`inline-flex items-center gap-1.5 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  layout === 'compact'
                    ? 'bg-surface-panel text-accent-primary shadow-subtle'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>精简横卡</span>
              </button>
              <button
                type="button"
                aria-pressed={layout === 'full'}
                data-export-layout="full"
                onClick={() => setLayout('full')}
                className={`inline-flex items-center gap-1.5 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  layout === 'full'
                    ? 'bg-surface-panel text-accent-primary shadow-subtle'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>完整排盘长图</span>
              </button>
            </div>

            <Badge tone="neutral" data-testid="export-pixel-size" className="tabular-nums">
              {Math.round(dims.width * exportScale)} × {Math.round(dims.height * exportScale)} px（{exportScale}x）
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border-subtle pt-2.5 text-xs">
            <div className="inline-flex items-center gap-2 text-ink-primary">
              <Switch
                id={aiSwitchId}
                aria-label="附带最近一轮 AI 解卦摘要"
                checked={hasAiSummary && includeAiSummary}
                disabled={!hasAiSummary}
                onCheckedChange={setIncludeAiSummary}
              />
              <label
                htmlFor={aiSwitchId}
                className={!hasAiSummary ? 'text-ink-muted' : 'cursor-pointer'}
              >
                附带最近一轮 AI 解卦摘要
              </label>
              {!hasAiSummary && (
                <span className="text-[11px] text-ink-muted">（暂无 AI 解读）</span>
              )}
            </div>

            <div className="inline-flex items-center gap-2 text-ink-primary">
              <Switch
                id={verifySwitchId}
                aria-label="显示验卦印章"
                checked={hasVerification && includeVerification}
                disabled={!hasVerification}
                onCheckedChange={setIncludeVerification}
              />
              <label
                htmlFor={verifySwitchId}
                className={!hasVerification ? 'text-ink-muted' : 'cursor-pointer'}
              >
                显示验卦印章
              </label>
              {!hasVerification && (
                <span className="text-[11px] text-ink-muted">（暂无验卦结论）</span>
              )}
            </div>
          </div>
        </div>

        <div
          data-testid="chart-export-preview"
          className="flex max-h-[52vh] items-start justify-center overflow-auto rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-3"
        >
          <img
            src={previewSrc}
            alt={`${chart.hexagrams.ben.fullName}排盘分享图预览`}
            className="h-auto max-w-full rounded-[var(--radius-control)] shadow-subtle"
          />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button variant="outline" onClick={() => void handleDownloadSvg()}>
            <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>下载 SVG</span>
          </Button>
          <Button disabled={exporting} onClick={() => void handleDownloadPng()}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{exporting ? '正在生成…' : '下载高清 PNG'}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
