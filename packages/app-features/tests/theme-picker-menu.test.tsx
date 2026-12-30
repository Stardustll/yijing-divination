import { ThemeProvider } from '@yijing/ui';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMemoryHost } from '../src/host/memoryHost';
import { AppSidebar } from '../src/shell/AppSidebar';
import { YijingApp } from '../src/shell/YijingApp';

describe('ThemePickerMenu', () => {
  it('opens a portal popover in desktop sidebar (expanded & collapsed), directly selects any theme, and closes on Escape / outside click', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const auth = await host.apiClient.getAuthState();

    render(
      <ThemeProvider defaultTheme="xuanzhi" storage={null}>
        <AppSidebar
          activeSpace="cast"
          onSelectSpace={() => {}}
          onOpenCommandPalette={() => {}}
          authState={auth}
          syncStatus={{
            mode: 'offline',
            state: 'idle',
            serverUrl: null,
            lastSyncedAt: null,
            cursor: 0,
            cloudTarget: null
          }}
          onLogout={() => {}}
        />
      </ThemeProvider>
    );

    const trigger = screen.getByRole('button', { name: /选择主题（当前：宣纸朱砂）/ });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    // 1. 打开浮窗，直选第 4 项「极简石墨」，无需连点轮换
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: '主题选择浮窗' });
    expect(menu.parentElement).toBe(document.body);

    const items = within(menu).getAllByRole('menuitemradio');
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveAttribute('aria-checked', 'true');
    expect(items[3]).toHaveAttribute('aria-checked', 'false');

    await user.click(items[3]!);
    expect(document.documentElement.dataset.theme).toBe('minimal-dark');
    expect(screen.queryByRole('menu', { name: '主题选择浮窗' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /选择主题（当前：极简石墨）/ })
    ).toHaveAttribute('aria-expanded', 'false');

    // 2. 折叠侧栏后仍可通过 Portal 正常弹出并用 Escape 关闭
    await user.click(screen.getByRole('button', { name: '折叠侧边栏' }));
    const collapsedTrigger = screen.getByRole('button', { name: /选择主题（当前：极简石墨）/ });
    await user.click(collapsedTrigger);
    expect(screen.getByRole('menu', { name: '主题选择浮窗' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: '主题选择浮窗' })).not.toBeInTheDocument();
    expect(collapsedTrigger).toHaveFocus();

    // 3. 点击外部区域自动关闭
    await user.click(collapsedTrigger);
    expect(screen.getByRole('menu', { name: '主题选择浮窗' })).toBeInTheDocument();
    await user.click(document.body);
    expect(screen.queryByRole('menu', { name: '主题选择浮窗' })).not.toBeInTheDocument();
  });

  it('opens theme picker popover in mobile header inside YijingApp and switches directly to yaomo', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();

    render(<YijingApp host={host} defaultTheme="xuanzhi" initialSpace="cast" />);

    const mobileHeader = screen.getByLabelText('移动端顶部栏');
    const trigger = within(mobileHeader).getByRole('button', { name: /选择主题（当前：宣纸朱砂）/ });
    await user.click(trigger);

    const menu = screen.getByRole('menu', { name: '主题选择浮窗' });
    const yaomoOption = within(menu).getByRole('menuitemradio', { name: /暗夜曜墨/ });
    await user.click(yaomoOption);

    expect(document.documentElement.dataset.theme).toBe('yaomo');
    expect(screen.queryByRole('menu', { name: '主题选择浮窗' })).not.toBeInTheDocument();
    expect(
      within(mobileHeader).getByRole('button', { name: /选择主题（当前：暗夜曜墨）/ })
    ).toBeInTheDocument();
  });
});
