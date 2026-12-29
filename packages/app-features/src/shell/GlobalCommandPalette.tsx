import { getMeta } from '@yijing/core/meta';
import type { ReadingRecord } from '@yijing/contracts';
import { CommandPalette, useTheme, type CommandItem, type ThemeId } from '@yijing/ui';
import {
  BookOpen,
  Compass,
  History,
  LayoutDashboard,
  Palette,
  Settings,
  ShieldAlert,
  Sparkles
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppSpaceId } from './AppSidebar';

/** GlobalCommandPalette 全局命令面板属性。 */
export interface GlobalCommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  readings: ReadingRecord[];
  isAdmin: boolean;
  onNavigateSpace: (space: AppSpaceId) => void;
  onOpenReadingById: (chartId: string) => void;
  onOpenHexagram: (number: number) => void;
  onSearchReadings?: (query: string) => Promise<ReadingRecord[]>;
}

const META = getMeta();

/**
 * 全局 `Cmd/Ctrl + K` 快捷命令面板：支持瞬时检索全部 64 卦（源自 `@yijing/core` `getMeta()`）、
 * 已存历史卦录、五大核心空间导航及四套视觉主题切换。
 *
 * @param props 开关态、历史卦录与导航回调
 * @returns 封装好的全局命令面板
 */
export function GlobalCommandPalette({
  open,
  onOpenChange,
  readings,
  isAdmin,
  onNavigateSpace,
  onOpenReadingById,
  onOpenHexagram,
  onSearchReadings
}: GlobalCommandPaletteProps) {
  const { setTheme, themes } = useTheme();
  const [searchResults, setSearchResults] = useState<ReadingRecord[] | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (!onSearchReadings) return;
      const trimmed = nextQuery.trim();
      if (!trimmed) {
        seqRef.current += 1;
        setSearchResults(null);
        return;
      }
      const seq = ++seqRef.current;
      debounceRef.current = setTimeout(() => {
        void onSearchReadings(trimmed)
          .then((items) => {
            if (seq === seqRef.current) setSearchResults(items);
          })
          .catch(() => {
            if (seq === seqRef.current) setSearchResults(null);
          });
      }, 200);
    },
    [onSearchReadings]
  );

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const commands = useMemo<CommandItem[]>(() => {
    const viewCommands: CommandItem[] = [
      {
        id: 'nav-cast',
        label: '前往起卦排盘',
        group: '工作空间',
        keywords: ['cast', '起卦', '摇卦', '大衍', '梅花'],
        shortcut: '1',
        icon: <Sparkles className="h-4 w-4" />,
        onSelect: () => onNavigateSpace('cast')
      },
      {
        id: 'nav-workbench',
        label: '前往排盘工作台',
        group: '工作空间',
        keywords: ['workbench', '工作台', '解卦'],
        shortcut: '2',
        icon: <LayoutDashboard className="h-4 w-4" />,
        onSelect: () => onNavigateSpace('workbench')
      },
      {
        id: 'nav-ledger',
        label: '前往卦录卷宗',
        group: '工作空间',
        keywords: ['ledger', '卦录', '历史', '验卦'],
        shortcut: '3',
        icon: <History className="h-4 w-4" />,
        onSelect: () => onNavigateSpace('ledger')
      },
      {
        id: 'nav-library',
        label: '前往六十四卦典籍库',
        group: '工作空间',
        keywords: ['library', '典籍', '64卦', '周易'],
        shortcut: '4',
        icon: <BookOpen className="h-4 w-4" />,
        onSelect: () => onNavigateSpace('library')
      },
      {
        id: 'nav-settings',
        label: '前往设置与策略中心',
        group: '工作空间',
        keywords: ['settings', '设置', '策略', '同步', '主题', 'AI'],
        shortcut: '5',
        icon: <Settings className="h-4 w-4" />,
        onSelect: () => onNavigateSpace('settings')
      }
    ];

    if (isAdmin) {
      viewCommands.push({
        id: 'nav-admin',
        label: '进入站点管理中心',
        group: '工作空间',
        keywords: ['admin', '管理', '审计', '配额'],
        icon: <ShieldAlert className="h-4 w-4" />,
        onSelect: () => onNavigateSpace('admin')
      });
    }

    const themeCommands: CommandItem[] = themes.map((t) => ({
      id: `theme-${t.id}`,
      label: `切换主题：${t.name}`,
      group: '主题皮肤',
      keywords: ['theme', '主题', '皮肤', t.id, t.name, t.shortName, t.colorScheme],
      icon: <Palette className="h-4 w-4" />,
      onSelect: () => setTheme(t.id as ThemeId)
    }));

    const effectiveReadings = searchResults ?? readings;
    const readingCommands: CommandItem[] = effectiveReadings.slice(0, 30).map((r) => ({
      id: `reading-${r.chartId}`,
      label: `${r.benName}${r.bianName ? `之${r.bianName}` : ''} · ${r.question || r.chartId}`,
      group: '已存卦录',
      keywords: [r.chartId, r.benName, r.bianName, r.question, r.categoryName, r.mode],
      icon: <Compass className="h-4 w-4" />,
      onSelect: () => onOpenReadingById(r.chartId)
    }));

    const hexagramCommands: CommandItem[] = META.hexagramsSummary.map((hex) => ({
      id: `hex-${hex.number}`,
      label: `${hex.unicode} 第${hex.number}卦 ${hex.fullName}（${hex.palace}宫）`,
      group: '六十四卦速查',
      keywords: [String(hex.number), hex.name, hex.fullName, hex.pinyin, hex.palace, hex.guaci],
      icon: <BookOpen className="h-4 w-4" />,
      onSelect: () => onOpenHexagram(hex.number)
    }));

    return [...viewCommands, ...themeCommands, ...readingCommands, ...hexagramCommands];
  }, [isAdmin, onNavigateSpace, onOpenHexagram, onOpenReadingById, readings, searchResults, setTheme, themes]);

  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      onQueryChange={handleQueryChange}
      commands={commands}
      placeholder="搜索 64 卦、历史卦录、空间或切换四套主题…"
      emptyText="未找到匹配的卦象、卦录或命令"
    />
  );
}
