import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { LibraryView } from '../src/core-views/LibraryView';
import { SettingsStrategyView } from '../src/core-views/SettingsStrategyView';
import { createMemoryHost } from '../src/host/memoryHost';

describe('LibraryView & SettingsStrategyView', () => {
  it('renders all 64 hexagrams, filters by palace/search, and opens detail drawer with static Najia', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ThemeProvider>
        <LibraryView />
      </ThemeProvider>
    );

    const matrix = screen.getByTestId('hexagram-matrix');
    expect(matrix.querySelectorAll('[data-hex-number]').length).toBe(64);

    // 筛选乾宫应为 8 卦（使用主题化 Radix Select）
    await user.click(screen.getByRole('combobox', { name: '按八宫筛选' }));
    await user.click(screen.getByRole('option', { name: '乾宫八卦' }));
    expect(matrix.querySelectorAll('[data-hex-number]').length).toBe(8);

    // 点击第 1 卦乾为天展开经传原文与静态纳甲
    await user.click(matrix.querySelector('[data-hex-number="1"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/第 1 卦 · 乾为天/)).toBeInTheDocument();
      expect(screen.getByText('静态京房纳甲与六爻经文')).toBeInTheDocument();
    });
  });

  it('switches all 4 themes, supports sync config + conflict modal, and contains ZERO CLI or Skill installer UI', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const initialAuth = await host.apiClient.getAuthState();

    const { container } = render(
      <ThemeProvider defaultTheme="xuanzhi">
        <ToastProvider>
          <SettingsStrategyView
            host={host}
            authState={initialAuth}
            onAuthChange={() => {}}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    // 1. 切换全部 4 套主题并验证 document.documentElement.dataset.theme
    await user.click(screen.getByRole('tab', { name: '主题外观' }));
    for (const themeId of ['yaomo', 'minimal-light', 'minimal-dark', 'xuanzhi'] as const) {
      const card = container.querySelector(`[data-theme-card="${themeId}"]`) as HTMLElement;
      expect(card).not.toBeNull();
      await user.click(card);
      expect(document.documentElement.dataset.theme).toBe(themeId);
    }

    // 2. 多通道同步配置与冲突预检弹窗
    await user.click(screen.getByRole('tab', { name: '多通道同步' }));
    const serverInput = screen.getByLabelText('自建服务器地址');
    await user.type(serverInput, 'https://sync.example.com');
    await user.click(screen.getByRole('button', { name: '应用' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '同步预检与冲突预览' })).not.toBeDisabled();
    });
    await user.click(screen.getByRole('button', { name: '同步预检与冲突预览' }));
    await waitFor(() => {
      expect(screen.getByText('服务器同步预检与冲突裁决')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: '取消' }));

    // 3. 关于页：仅含静态文档链接，严禁任何 CLI 或 Agent Skill 安装器文案
    await user.click(screen.getByRole('tab', { name: '关于与典籍' }));
    const aboutText = container.textContent ?? '';
    expect(screen.getByRole('link', { name: /GitHub 在线使用文档/ })).toHaveAttribute(
      'href',
      expect.stringContaining('github.com')
    );
    expect(aboutText).not.toMatch(/detect-harnesses|install-skill|Agent Skill|安装 Skill|CLI 工具/);
  });

  it('preserves unsaved strategy draft on Diff compare and hydrates saved cloudTarget in SyncTab', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    await host.storage.saveStrategy({
      name: '历史版本 v2',
      patch: { liuyaoWeights: { monthWeight: 1.3 } },
      recordProposal: false
    });
    await host.syncBridge.saveCloudTarget({
      provider: 'webdav',
      endpointUrl: 'https://dav.example.org',
      basePath: '/custom-yijing',
      username: 'alice'
    });
    const initialAuth = await host.apiClient.getAuthState();

    render(
      <ThemeProvider defaultTheme="xuanzhi">
        <ToastProvider>
          <SettingsStrategyView host={host} authState={initialAuth} onAuthChange={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    const nameInput = await screen.findByLabelText('新版本名称');
    await user.clear(nameInput);
    await user.type(nameInput, '未保存草稿名称');

    const diffButtons = screen.getAllByRole('button', { name: '对比 Diff' });
    expect(diffButtons.length).toBeGreaterThan(0);
    await user.click(diffButtons[0]!);
    expect(screen.getByLabelText('新版本名称')).toHaveValue('未保存草稿名称');

    await user.click(screen.getByRole('tab', { name: '多通道同步' }));
    await waitFor(() => {
      expect(screen.getByLabelText('云同步端点 URL')).toHaveValue('https://dav.example.org');
      expect(screen.getByLabelText('WebDAV 用户名')).toHaveValue('alice');
      expect(screen.getByLabelText('远端目录')).toHaveValue('/custom-yijing');
    });
  });
});
