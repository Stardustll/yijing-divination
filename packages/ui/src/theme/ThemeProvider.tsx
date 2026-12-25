import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react';

/** 内置四套语义主题标识。 */
export type ThemeId = 'xuanzhi' | 'yaomo' | 'minimal-light' | 'minimal-dark';

/** 主题元信息定义，用于主题切换器与文档展示。 */
export interface ThemeMeta {
  id: ThemeId;
  name: string;
  shortName: string;
  colorScheme: 'light' | 'dark';
  description: string;
}

/** 可注入的持久化存储接口（默认使用浏览器 localStorage）。 */
export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** ThemeProvider 组件属性。 */
export interface ThemeProviderProps {
  children: ReactNode;
  defaultTheme?: ThemeId;
  storageKey?: string;
  storage?: ThemeStorage | null;
}

/** useTheme 返回的上下文值。 */
export interface ThemeContextValue {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
  cycleTheme: () => void;
  isDark: boolean;
  themes: readonly ThemeMeta[];
}

/** 内置主题元数据列表。 */
export const THEME_LIST: readonly ThemeMeta[] = [
  {
    id: 'xuanzhi',
    name: '宣纸朱砂',
    shortName: '宣纸',
    colorScheme: 'light',
    description: '新中式现代极简浅色，宣纸底色与朱砂黛青点缀'
  },
  {
    id: 'yaomo',
    name: '暗夜曜墨',
    shortName: '曜墨',
    colorScheme: 'dark',
    description: '曜墨深色护眼工作台，柔暖羊皮墨文与朱砂亮标'
  },
  {
    id: 'minimal-light',
    name: '极简素白',
    shortName: '素白',
    colorScheme: 'light',
    description: '中性现代单色素白界面，零复古装饰'
  },
  {
    id: 'minimal-dark',
    name: '极简石墨',
    shortName: '石墨',
    colorScheme: 'dark',
    description: '中性石墨深色界面，高对比度冷静排盘体验'
  }
] as const;

const VALID_THEME_IDS = new Set<ThemeId>(THEME_LIST.map((item) => item.id));
const DARK_THEME_IDS = new Set<ThemeId>(
  THEME_LIST.filter((item) => item.colorScheme === 'dark').map((item) => item.id)
);

const ThemeContext = createContext<ThemeContextValue | null>(null);

/**
 * 多主题上下文提供器，负责从可注入存储恢复主题、持久化变更并同步 `document.documentElement.dataset.theme`。
 *
 * @param props ThemeProvider 属性配置
 * @returns 包裹子节点的 ThemeContext.Provider
 */
export function ThemeProvider({
  children,
  defaultTheme = 'xuanzhi',
  storageKey = 'yijing-theme',
  storage
}: ThemeProviderProps) {
  const activeStorage: ThemeStorage | null =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
        ? window.localStorage
        : null;

  const [theme, setThemeState] = useState<ThemeId>(() => {
    const persisted = activeStorage?.getItem(storageKey);
    return persisted && VALID_THEME_IDS.has(persisted as ThemeId)
      ? (persisted as ThemeId)
      : defaultTheme;
  });

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = DARK_THEME_IDS.has(theme) ? 'dark' : 'light';
    }
  }, [theme]);

  const setTheme = useCallback(
    (next: ThemeId) => {
      const normalized = VALID_THEME_IDS.has(next) ? next : defaultTheme;
      setThemeState(normalized);
      activeStorage?.setItem(storageKey, normalized);
    },
    [activeStorage, defaultTheme, storageKey]
  );

  const cycleTheme = useCallback(() => {
    const currentIndex = THEME_LIST.findIndex((item) => item.id === theme);
    const nextItem = THEME_LIST[(currentIndex + 1) % THEME_LIST.length];
    setTheme(nextItem.id);
  }, [setTheme, theme]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      setTheme,
      cycleTheme,
      isDark: DARK_THEME_IDS.has(theme),
      themes: THEME_LIST
    }),
    [theme, setTheme, cycleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/**
 * 读取当前主题状态与切换操作。必须在 `ThemeProvider` 内部使用。
 *
 * @returns 当前主题上下文对象
 */
export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}
