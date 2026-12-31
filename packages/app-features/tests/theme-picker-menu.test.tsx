import { ThemeProvider } from '@yijing/ui';
import { fireEvent, render, screen, within } from '@testing-library/react';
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

  it('supports keyboard navigation (ArrowDown/ArrowUp/Home/End/Enter/Tab) and pointerdown outside close', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const auth = await host.apiClient.getAuthState();

    render(
      <ThemeProvider defaultTheme="yaomo" storage={null}>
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

    const trigger = screen.getByRole('button', { name: /选择主题（当前：暗夜曜墨）/ });
    trigger.focus();

    // 1. 触发按钮上按 ArrowDown 直接打开并自动聚焦当前选中项（暗夜曜墨，索引 1）
    await user.keyboard('{ArrowDown}');
    const menu = screen.getByRole('menu', { name: '主题选择浮窗' });
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items[1]).toHaveFocus();

    // 2. ArrowDown / ArrowUp 循环切项，Home / End 跳首尾
    await user.keyboard('{ArrowDown}');
    expect(items[2]).toHaveFocus();
    await user.keyboard('{End}');
    expect(items[3]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(items[0]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(items[3]).toHaveFocus();
    await user.keyboard('{Home}');
    expect(items[0]).toHaveFocus();

    // 3. Enter 确认切换至首项「宣纸朱砂」、关闭浮窗并归还焦点至触发按钮
    await user.keyboard('{Enter}');
    expect(document.documentElement.dataset.theme).toBe('xuanzhi');
    expect(screen.queryByRole('menu', { name: '主题选择浮窗' })).not.toBeInTheDocument();
    const nextTrigger = screen.getByRole('button', { name: /选择主题（当前：宣纸朱砂）/ });
    expect(nextTrigger).toHaveFocus();

    // 4. Tab 关闭浮窗，避免焦点离场后菜单悬空
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menu', { name: '主题选择浮窗' })).toBeInTheDocument();
    await user.keyboard('{Tab}');
    expect(screen.queryByRole('menu', { name: '主题选择浮窗' })).not.toBeInTheDocument();

    // 5. 外点关闭兼容 pointerdown（缺失 PointerEvent 时回退 mousedown）
    await user.click(nextTrigger);
    expect(screen.getByRole('menu', { name: '主题选择浮窗' })).toBeInTheDocument();
    if ('PointerEvent' in window) {
      fireEvent.pointerDown(document.body);
    } else {
      fireEvent.mouseDown(document.body);
    }
    expect(screen.queryByRole('menu', { name: '主题选择浮窗' })).not.toBeInTheDocument();
  });
});
