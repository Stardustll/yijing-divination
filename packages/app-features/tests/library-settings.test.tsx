import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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

  it('edits private AI configs with backfill, preserved key/isActive, edit-mode probe, cancel and delete reset', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const activeCfg = await host.storage.upsertAiConfig({
      name: '主力本地模型',
      provider: 'custom',
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'sk-existing-secret',
      model: 'qwen-local',
      contextWindow: 65536,
      reasoningEffort: 'medium',
      isActive: true
    });
    const inactiveCfg = await host.storage.upsertAiConfig({
      name: '备用 OpenAI',
      provider: 'openai',
      baseUrl: 'https://api.example.org/v1',
      apiKey: 'sk-backup-secret',
      model: 'gpt-custom',
      contextWindow: 32768,
      reasoningEffort: 'low',
      isActive: false
    });

    const upsertSpy = vi.spyOn(host.storage, 'upsertAiConfig');
    const fetchSpy = vi.spyOn(host.apiClient, 'fetchAiModels').mockResolvedValue({
      ok: true,
      provider: 'custom',
      models: ['qwen-local', 'qwen-plus'],
      source: 'remote'
    });
    const testSpy = vi.spyOn(host.apiClient, 'testAiConnection').mockResolvedValue({
      ok: true,
      provider: 'custom',
      model: 'qwen-plus',
      latencyMs: 42
    });

    const initialAuth = await host.apiClient.getAuthState();
    render(
      <ThemeProvider defaultTheme="xuanzhi">
        <ToastProvider>
          <SettingsStrategyView
            host={host}
            authState={initialAuth}
            defaultTab="ai"
            onAuthChange={() => {}}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    const activeRow = (await screen.findByText('主力本地模型')).closest('[data-ai-config-id]') as HTMLElement;
    const inactiveRow = screen.getByText('备用 OpenAI').closest('[data-ai-config-id]') as HTMLElement;

    // 1. 点击编辑回填全部字段，API Key 留空并提示保留加密密钥
    await user.click(within(activeRow).getByRole('button', { name: '编辑' }));
    expect(activeRow).toHaveAttribute('data-editing', 'true');
    expect(screen.getByText('编辑私有 AI 渠道')).toBeInTheDocument();
    expect(screen.getByLabelText('配置名称')).toHaveValue('主力本地模型');
    expect(screen.getByLabelText('Base URL')).toHaveValue('http://127.0.0.1:3425/v1');
    expect(screen.getByLabelText('模型名称')).toHaveValue('qwen-local');
    expect(screen.getByLabelText('上下文窗口（Tokens）')).toHaveValue(65536);
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(screen.getByText('已保存加密密钥，留空则保持不变')).toBeInTheDocument();

    // 2. 编辑态未保存前拉取模型与测速携带 editingId 与当前表单字段
    const modelInput = screen.getByLabelText('模型名称');
    await user.clear(modelInput);
    await user.type(modelInput, 'qwen-plus');
    await user.click(screen.getByRole('button', { name: '拉取模型列表' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith({
        id: activeCfg.id,
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKey: undefined
      });
    });

    await user.click(screen.getByRole('button', { name: '测试连通性' }));
    await waitFor(() => {
      expect(testSpy).toHaveBeenCalledWith({
        id: activeCfg.id,
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKey: undefined,
        model: 'qwen-plus'
      });
    });

    // 3. 留空 API Key 保存修改，携带 id 并保持原 isActive=true，随后退出编辑态
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith({
        id: activeCfg.id,
        name: '主力本地模型',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKey: undefined,
        model: 'qwen-plus',
        contextWindow: 65536,
        reasoningEffort: 'medium',
        isActive: true
      });
    });
    await waitFor(() => {
      expect(screen.getByText('新增私有 AI 渠道')).toBeInTheDocument();
    });

    // 4. 编辑非激活渠道并点击取消编辑
    await user.click(within(inactiveRow).getByRole('button', { name: '编辑' }));
    expect(screen.getByLabelText('配置名称')).toHaveValue('备用 OpenAI');
    await user.click(screen.getByRole('button', { name: '取消编辑' }));
    expect(screen.getByText('新增私有 AI 渠道')).toBeInTheDocument();
    expect(screen.getByLabelText('配置名称')).toHaveValue('');

    // 5. 编辑后直接删除正在编辑的渠道，自动退出编辑态并重置表单
    const refreshedInactiveRow = screen
      .getByText('备用 OpenAI')
      .closest('[data-ai-config-id]') as HTMLElement;
    await user.click(within(refreshedInactiveRow).getByRole('button', { name: '编辑' }));
    expect(screen.getByLabelText('配置名称')).toHaveValue('备用 OpenAI');
    await user.click(screen.getByRole('button', { name: '删除 AI 配置 备用 OpenAI' }));
    await waitFor(() => {
      expect(screen.getByText('新增私有 AI 渠道')).toBeInTheDocument();
      expect(screen.getByLabelText('配置名称')).toHaveValue('');
    });
    expect(inactiveCfg.id).toBeGreaterThan(0);
  });
});
