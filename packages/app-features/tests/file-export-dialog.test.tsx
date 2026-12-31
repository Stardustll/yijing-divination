import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';

describe('FileExportDialog in WorkbenchView', () => {
  it('merges MD and HTML downloads into a single Export File dialog with format switching and copy', async () => {
    const user = userEvent.setup({ delay: null });
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'file-export-dialog',
      question: '合并文件导出弹窗测试'
    });
    const exportFile = vi.fn().mockResolvedValue(true);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    });

    const host = { ...createMemoryHost({ initialCharts: [chart] }), exportFile };

    try {
      render(
        <ThemeProvider>
          <ToastProvider>
            <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
          </ToastProvider>
        </ThemeProvider>
      );

      // 顶栏仅保留单个「导出文件」入口，保留「导出图片」与「复制报告」
      expect(screen.getByRole('button', { name: '导出图片' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '复制报告' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '导出 MD' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '卷宗 HTML' })).not.toBeInTheDocument();

      // 1. 默认选中 Markdown 报告并下载，随后自动关闭弹窗
      await user.click(screen.getByRole('button', { name: '导出文件' }));
      expect(await screen.findByText('导出报告文件')).toBeInTheDocument();
      expect(screen.getByText(`${chart.chartId}-report.md`)).toBeInTheDocument();
      expect(
        screen.getByText(`${chart.chartId}-${chart.hexagrams.ben.fullName}.html`)
      ).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: '复制 Markdown' }));
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(expect.stringContaining(chart.chartId));
      });

      await user.click(screen.getByRole('button', { name: '下载所选文件' }));
      await waitFor(() => {
        expect(exportFile).toHaveBeenCalledWith(
          `${chart.chartId}-report.md`,
          expect.stringContaining(chart.chartId),
          'text/markdown;charset=utf-8'
        );
        expect(screen.queryByText('导出报告文件')).not.toBeInTheDocument();
      });

      // 2. 再次打开弹窗，切换为古典卷宗 HTML 并下载，随后自动关闭弹窗
      await user.click(screen.getByRole('button', { name: '导出文件' }));
      const htmlOption = await screen.findByRole('button', { name: /古典卷宗/ });
      await user.click(htmlOption);
      expect(htmlOption).toHaveAttribute('aria-pressed', 'true');

      await user.click(screen.getByRole('button', { name: '下载所选文件' }));
      await waitFor(() => {
        expect(exportFile).toHaveBeenCalledWith(
          `${chart.chartId}-${chart.hexagrams.ben.fullName}.html`,
          expect.stringContaining('<!DOCTYPE html>'),
          'text/html;charset=utf-8'
        );
        expect(screen.queryByText('导出报告文件')).not.toBeInTheDocument();
      });
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: origClipboard,
        configurable: true
      });
    }
  });
});
