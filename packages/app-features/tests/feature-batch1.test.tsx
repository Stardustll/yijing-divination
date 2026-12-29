import { divine } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ArchiveTransferDialog } from '../src/components/ArchiveTransferDialog';
import { CastView } from '../src/core-views/CastView';
import { LedgerView } from '../src/core-views/LedgerView';
import { SettingsStrategyView } from '../src/core-views/SettingsStrategyView';
import { createMemoryHost } from '../src/host/memoryHost';
import { GlobalCommandPalette } from '../src/shell/GlobalCommandPalette';
import { YijingApp } from '../src/shell/YijingApp';

describe('Feature Batch 1 UI & Host enhancements', () => {
  it('CastView supports school micro-guide, ganzhiOverride casting, city longitude preset, and meihua omen chips', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    let capturedYear = '';

    render(
      <ThemeProvider>
        <ToastProvider>
          <CastView
            host={host}
            onCastComplete={(chart) => {
              capturedYear = chart.calendar.pillars.year.ganzhi;
            }}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: '如何选派？' }));
    expect(screen.getByRole('region', { name: '三派选派指引' })).toBeInTheDocument();

    // Switch to 干支直排 and verify 4 pillar selects render
    await user.click(screen.getByRole('button', { name: '干支直排' }));
    expect(screen.getByRole('combobox', { name: '年柱' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '月柱' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '日柱' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '时柱' })).toBeInTheDocument();

    // Turn on true solar time and pick a city from Radix Select
    await user.click(screen.getByRole('switch', { name: '启用真太阳时经度修正' }));
    await user.click(screen.getByRole('combobox', { name: '选择城市经度' }));
    await user.click(screen.getByRole('option', { name: /成都/ }));
    expect(screen.getByLabelText('当地经度')).toHaveValue(104.07);

    // Switch to Meihua and append quick omen chip, then cast with ganzhiOverride
    await user.click(screen.getByRole('button', { name: /梅花易数/ }));
    await user.click(screen.getByRole('button', { name: '东方来人' }));
    expect(screen.getByLabelText(/现场外应记录/)).toHaveValue('东方来人');

    await user.click(screen.getByRole('button', { name: '以当前时刻起梅花卦' }));
    await waitFor(() => {
      expect(capturedYear).toBe('甲辰');
    });
  });

  it('LedgerView renders KPI strip and filters pending readings on click', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const verified = divine({ mode: 'liuyao', method: 'coins', seed: 'kpi-v', question: '已验卦' });
    const pending = divine({ mode: 'meihua', method: 'numbers', numbers: [3, 8, 2], question: '待验卦' });
    await host.storage.saveReading(verified);
    await host.storage.saveReading(pending);
    await host.storage.upsertVerification(verified.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '如期兑现',
      feedbackTags: [],
      userNotes: ''
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <LedgerView host={host} onOpenReading={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('ledger-kpi-strip')).toBeInTheDocument();
      expect(screen.getByText(/已验卦/)).toBeInTheDocument();
      expect(screen.getByText(/待验卦/)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /待验数/ }));
    await waitFor(() => {
      expect(screen.getByText(/待验卦/)).toBeInTheDocument();
      expect(screen.queryByText(/已验卦/)).not.toBeInTheDocument();
    });
  });

  it('ArchiveTransferDialog supports encrypted export via host.exportFile and passphrase import via host.importFile', async () => {
    const user = userEvent.setup({ delay: null });
    const exportFile = vi.fn().mockResolvedValue(true);
    const importFile = vi.fn().mockResolvedValue({
      filename: 'secret.yijing',
      content: JSON.stringify({ format: 'yijing-archive-encrypted', encrypted: true, cipher: {} })
    });
    const baseHost = createMemoryHost();
    const host = {
      ...baseHost,
      exportFile,
      importFile,
      syncBridge: {
        ...baseHost.syncBridge,
        exportArchive: vi.fn().mockResolvedValue({ format: 'yijing-archive-encrypted', encrypted: true }),
        importArchive: vi.fn().mockResolvedValue({
          readings: 2,
          verifications: 1,
          interpretations: 0,
          strategies: 1,
          aiConfigs: 0
        })
      }
    };

    const { rerender } = render(
      <ThemeProvider>
        <ToastProvider>
          <ArchiveTransferDialog
            host={host}
            exportOpen={true}
            onExportOpenChange={() => {}}
            renderImportTrigger={(openImport) => (
              <button type="button" onClick={openImport}>
                触发导入
              </button>
            )}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.type(screen.getByLabelText('加密口令（可选）'), 'pass-123');
    await user.type(screen.getByLabelText('确认加密口令'), 'pass-123');
    await user.click(screen.getByRole('button', { name: '确认导出' }));
    await waitFor(() => {
      expect(exportFile).toHaveBeenCalledTimes(1);
    });

    rerender(
      <ThemeProvider>
        <ToastProvider>
          <ArchiveTransferDialog
            host={host}
            exportOpen={false}
            onExportOpenChange={() => {}}
            renderImportTrigger={(openImport) => (
              <button type="button" onClick={openImport}>
                触发导入
              </button>
            )}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: '触发导入' }));
    const passInput = await screen.findByLabelText('解密口令');
    await user.type(passInput, 'pass-123');
    await user.click(screen.getByRole('button', { name: '解密并导入' }));
    await waitFor(() => {
      expect(host.syncBridge.importArchive).toHaveBeenCalledWith(
        expect.objectContaining({ format: 'yijing-archive-encrypted' }),
        'pass-123'
      );
    });
  });

  it('GlobalCommandPalette triggers async onSearchReadings after debounce', async () => {
    const user = userEvent.setup({ delay: null });
    const oldChart = divine({ mode: 'liuyao', method: 'coins', seed: 'old-search', question: '陈年旧卦关键字' });
    const onSearchReadings = vi.fn().mockResolvedValue([
      {
        chartId: oldChart.chartId,
        createdAt: oldChart.createdAt,
        updatedAt: oldChart.createdAt,
        deletedAt: null,
        mode: oldChart.mode,
        method: oldChart.method,
        question: oldChart.question,
        categoryId: 'general',
        categoryName: '综合占问',
        benName: oldChart.hexagrams.ben.fullName,
        bianName: oldChart.hexagrams.bian?.fullName ?? '',
        ruleSummary: '',
        strategyVersionId: 1,
        strategyVersion: 1,
        strategyName: 'v1',
        interpretationCount: 0,
        hasAiInterpretation: false,
        followUpCount: 0,
        verification: null,
        chart: oldChart as unknown as Record<string, unknown>
      }
    ]);

    render(
      <ThemeProvider>
        <GlobalCommandPalette
          open={true}
          onOpenChange={() => {}}
          readings={[]}
          isAdmin={false}
          onNavigateSpace={() => {}}
          onOpenReadingById={() => {}}
          onOpenHexagram={() => {}}
          onSearchReadings={onSearchReadings}
        />
      </ThemeProvider>
    );

    await user.type(screen.getByRole('combobox', { name: '搜索命令' }), '陈年旧卦');
    await waitFor(() => {
      expect(onSearchReadings).toHaveBeenCalledWith('陈年旧卦');
      expect(screen.getByText(/陈年旧卦关键字/)).toBeInTheDocument();
    });
  });

  it('Desktop titlebar Pin button and AboutTab openDataDir wire through AppHostAdapter', async () => {
    const user = userEvent.setup({ delay: null });
    const togglePin = vi.fn().mockResolvedValue(true);
    const openDataDir = vi.fn().mockResolvedValue(undefined);
    const host = {
      ...createMemoryHost({
        platform: 'desktop',
        windowControls: { minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn(), togglePin }
      }),
      openDataDir
    };

    render(<YijingApp host={host} />);
    const pinBtn = await screen.findByRole('button', { name: '窗口置顶' });
    await user.click(pinBtn);
    await waitFor(() => {
      expect(togglePin).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: '取消窗口置顶' })).toHaveAttribute('aria-pressed', 'true');
    });

    const auth = await host.apiClient.getAuthState();
    render(
      <ThemeProvider>
        <ToastProvider>
          <SettingsStrategyView host={host} authState={auth} onAuthChange={() => {}} defaultTab="about" />
        </ToastProvider>
      </ThemeProvider>
    );
    await user.click(screen.getByRole('button', { name: '打开本地数据目录' }));
    await waitFor(() => {
      expect(openDataDir).toHaveBeenCalledTimes(1);
    });
  });
});
