import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@yijing/ui';
import { Check, Copy, Download, FileCode2, FileText } from 'lucide-react';
import { useState } from 'react';

/** 支持导出的文档格式标识。 */
export type FileExportFormat = 'markdown' | 'html';

/** FileExportDialog 文件导出格式选择弹窗属性。 */
export interface FileExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  markdownFilename: string;
  htmlFilename: string;
  onExportMarkdown: () => Promise<void> | void;
  onExportHtml: () => Promise<void> | void;
  onCopyMarkdown?: () => Promise<void> | void;
}

/**
 * 工作台文件导出格式选择弹窗：统一收敛 Markdown 报告与古典卷宗 HTML 两种下载格式，
 * 展示目标文件名并支持一键复制 Markdown 原文。
 *
 * @param props 弹窗显隐、目标文件名与导出/复制回调
 * @returns 文件导出选择模态框
 */
export function FileExportDialog({
  open,
  onOpenChange,
  markdownFilename,
  htmlFilename,
  onExportMarkdown,
  onExportHtml,
  onCopyMarkdown
}: FileExportDialogProps) {
  const [format, setFormat] = useState<FileExportFormat>('markdown');
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      if (format === 'markdown') {
        await onExportMarkdown();
      } else {
        await onExportHtml();
      }
      onOpenChange(false);
    } finally {
      setDownloading(false);
    }
  };

  const options: Array<{
    id: FileExportFormat;
    title: string;
    ext: string;
    description: string;
    filename: string;
    icon: typeof FileText;
  }> = [
    {
      id: 'markdown',
      title: 'Markdown 报告',
      ext: '.md',
      description:
        '包含三派隔离排盘明细、理法摘要、完整 AI 对话与验卦结论，适合导入 Obsidian / Notion 等笔记工具。',
      filename: markdownFilename,
      icon: FileText
    },
    {
      id: 'html',
      title: '古典卷宗',
      ext: '.html',
      description: '古典排版单页文档，支持浏览器离线留存、直接打印或另存为 PDF。',
      filename: htmlFilename,
      icon: FileCode2
    }
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>导出报告文件</DialogTitle>
          <DialogDescription>
            选择导出格式，下载后可用于笔记归档、离线留存或打印为 PDF。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2.5">
          {options.map((opt) => {
            const selected = format === opt.id;
            const Icon = opt.icon;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={selected}
                data-export-format={opt.id}
                onClick={() => setFormat(opt.id)}
                className={`flex w-full min-w-0 items-start gap-3 rounded-[var(--radius-panel)] border p-3.5 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary ${
                  selected
                    ? 'border-accent-primary-border bg-accent-primary-soft shadow-subtle'
                    : 'border-border-subtle bg-surface-panel hover:border-border-strong'
                }`}
              >
                <span
                  className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] border ${
                    selected
                      ? 'border-accent-primary-border bg-surface-panel text-accent-primary'
                      : 'border-border-subtle bg-surface-elevated text-ink-secondary'
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-serif text-sm font-bold text-ink-primary">
                      {opt.title}
                    </span>
                    <Badge tone={selected ? 'accent' : 'neutral'}>{opt.ext}</Badge>
                  </span>
                  <span className="mt-1 block text-xs leading-relaxed text-ink-secondary">
                    {opt.description}
                  </span>
                  <span className="mt-1.5 block break-all font-mono text-[11px] text-ink-muted">
                    {opt.filename}
                  </span>
                </span>
                {selected && (
                  <Check
                    className="mt-1 h-4 w-4 shrink-0 text-accent-primary"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>

        <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
          <div>
            {onCopyMarkdown && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void onCopyMarkdown()}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>复制 Markdown</span>
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
            <Button disabled={downloading} onClick={() => void handleDownload()}>
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{downloading ? '正在导出…' : '下载所选文件'}</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
