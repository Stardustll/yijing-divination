import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CommandPalette, type CommandItem } from '../src/components/primitives/CommandPalette';

describe('CommandPalette', () => {
  const buildCommands = () => {
    const onCast = vi.fn();
    const onTheme = vi.fn();
    const onArchive = vi.fn();
    const commands: CommandItem[] = [
      {
        id: 'cast-liuyao',
        label: '新建六爻摇卦',
        group: '起卦',
        keywords: ['liuyao', 'coins', '起卦'],
        shortcut: '⌘N',
        onSelect: onCast
      },
      {
        id: 'switch-yaomo',
        label: '切换暗夜曜墨主题',
        group: '外观',
        keywords: ['dark', 'yaomo', 'theme'],
        onSelect: onTheme
      },
      {
        id: 'open-archive',
        label: '打开卦例卷宗',
        group: '导航',
        keywords: ['ledger', 'history'],
        onSelect: onArchive
      }
    ];
    return { commands, onCast, onTheme, onArchive };
  };

  it('opens on Ctrl+K and Cmd+K, filters by query, and invokes command on Enter', async () => {
    const user = userEvent.setup({ delay: null });
    const { commands, onTheme, onCast } = buildCommands();

    render(<CommandPalette commands={commands} />);
    expect(screen.queryByRole('combobox', { name: '搜索命令' })).not.toBeInTheDocument();

    // Ctrl+K 打开
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const searchInput = screen.getByRole('combobox', { name: '搜索命令' });
    expect(searchInput).toBeInTheDocument();

    // 按关键词过滤
    await user.type(searchInput, 'yaomo');
    expect(screen.getByRole('option', { name: /切换暗夜曜墨主题/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /新建六爻摇卦/ })).not.toBeInTheDocument();

    // 回车执行命令并关闭面板
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(onTheme).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('combobox', { name: '搜索命令' })).not.toBeInTheDocument();

    // Cmd+K (metaKey) 再次打开并点击执行
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const castOption = screen.getByRole('option', { name: /新建六爻摇卦/ });
    await user.click(castOption);
    expect(onCast).toHaveBeenCalledTimes(1);
  });

  it('shows empty state when no command matches', async () => {
    const user = userEvent.setup({ delay: null });
    const { commands } = buildCommands();

    render(<CommandPalette commands={commands} defaultOpen={true} />);
    const input = screen.getByRole('combobox', { name: '搜索命令' });
    await user.type(input, '不存在的指令xyz');
    expect(screen.getByText('未找到匹配命令')).toBeInTheDocument();
  });

  it('navigates and executes interleaved grouped commands in visual grouped order', () => {
    const onA = vi.fn();
    const onB = vi.fn();
    const onC = vi.fn();
    const interleaved: CommandItem[] = [
      { id: 'a', label: '命令 A', group: '起卦', onSelect: onA },
      { id: 'b', label: '命令 B', group: '外观', onSelect: onB },
      { id: 'c', label: '命令 C', group: '起卦', onSelect: onC }
    ];

    render(<CommandPalette commands={interleaved} defaultOpen={true} />);
    const input = screen.getByRole('combobox', { name: '搜索命令' });
    const options = screen.getAllByRole('option');
    expect(options.map((el) => el.textContent)).toEqual(['命令 A', '命令 C', '命令 B']);

    // Visual index 1 is 命令 C (same group as 命令 A), NOT 命令 B
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onC).toHaveBeenCalledTimes(1);
    expect(onB).not.toHaveBeenCalled();
    expect(onA).not.toHaveBeenCalled();
  });
});
