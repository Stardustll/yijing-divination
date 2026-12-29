import { divine } from '@yijing/core';
import { Tabs, ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SyncTab } from '../src/core-views/settings/SyncTab';
import { createMemoryHost } from '../src/host/memoryHost';

describe('Feature Batch 3 SyncTab side-by-side conflict diff', () => {
  it('hydrates local previews, highlights differing fields, and supports bulk conflict decisions', async () => {
    const user = userEvent.setup({ delay: null });
    const baseHost = createMemoryHost();
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      seed: 'conflict-diff-seed',
      question: '本机占问内容'
    });
    await baseHost.storage.saveReading(chart);
    await baseHost.storage.updateReadingMeta(chart.chartId, { starred: true, tags: ['本机标签'] });

    const runServerSync = vi.fn().mockResolvedValue({
      ok: true,
      protocolVersion: 3,
      nextCursor: 10,
      serverTime: '2026-12-29T12:00:00.000Z',
      report: { pushed: 1, pulled: 0, unchanged: 0, conflictCount: 0, byEntity: {} },
      changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
      tombstones: []
    });

    const host = {
      ...baseHost,
      syncBridge: {
        ...baseHost.syncBridge,
        preflightServerSync: vi.fn().mockResolvedValue({
          ok: true,
          protocolVersion: 3,
          cursor: 5,
          serverCursorHead: 9,
          toPushCount: 1,
          toPullCount: 1,
          conflicts: [
            {
              entity: 'readings',
              key: chart.chartId,
              local: { updatedAt: '2026-12-29T11:00:00.000Z', syncSeq: 5 },
              cloud: { updatedAt: '2026-12-29T11:30:00.000Z', syncSeq: 9 },
              cloudPreview: {
                占问: '云端占问内容',
                卦象: `${chart.hexagrams.ben.fullName}${chart.hexagrams.bian ? ` → ${chart.hexagrams.bian.fullName}` : ''}`,
                收藏: '是',
                标签: '云端标签'
              }
            }
          ]
        }),
        runServerSync
      }
    };

    const syncStatus = {
      mode: 'server' as const,
      state: 'idle' as const,
      serverUrl: 'https://sync.example.com',
      lastSyncedAt: null,
      cursor: 5,
      cloudTarget: null
    };

    render(
      <ThemeProvider>
        <ToastProvider>
          <Tabs defaultValue="sync">
            <SyncTab
              host={host}
              syncStatus={syncStatus}
              onSyncStatusChange={() => {}}
              onAuthChange={() => {}}
              onReload={async () => {}}
            />
          </Tabs>
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: '同步预检与冲突预览' }));
    await waitFor(() => {
      expect(screen.getByText(`[卦录] ${chart.chartId}`)).toBeInTheDocument();
      expect(screen.getByText('本机占问内容')).toBeInTheDocument();
      expect(screen.getByText('云端占问内容')).toBeInTheDocument();
    });

    const diffRows = document.querySelectorAll('tr[data-diff="true"]');
    expect(diffRows.length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole('button', { name: '全部采用云端' }));
    await user.click(screen.getByRole('button', { name: '确认执行同步' }));
    await waitFor(() => {
      expect(runServerSync).toHaveBeenCalledWith([
        { entity: 'readings', key: chart.chartId, decision: 'cloud' }
      ]);
    });
  });
});
