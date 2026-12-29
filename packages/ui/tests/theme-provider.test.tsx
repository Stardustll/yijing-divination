import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  THEME_LIST,
  ThemeProvider,
  useTheme,
  type ThemeId,
  type ThemeStorage
} from '../src/theme/ThemeProvider';

function ThemeProbe() {
  const { theme, isDark, setTheme, cycleTheme, themes } = useTheme();
  return (
    <div>
      <span data-testid="current-theme">{theme}</span>
      <span data-testid="is-dark">{String(isDark)}</span>
      <span data-testid="theme-count">{themes.length}</span>
      {themes.map((item) => (
        <button key={item.id} type="button" onClick={() => setTheme(item.id)}>
          {item.id}
        </button>
      ))}
      <button type="button" onClick={cycleTheme}>
        cycle
      </button>
    </div>
  );
}

function createMemoryStorage(initial: Record<string, string> = {}): ThemeStorage & {
  store: Record<string, string>;
} {
  const store: Record<string, string> = { ...initial };
  return {
    store,
    getItem: (key) => (key in store ? store[key] : null),
    setItem: (key, value) => {
      store[key] = value;
    }
  };
}

function collectTsxFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsxFiles(full));
    } else if (entry.name.endsWith('.tsx')) {
      files.push(full);
    }
  }
  return files;
}

describe('ThemeProvider & Semantic Design Tokens', () => {
  it('switches cleanly across all 4 built-in themes and persists to injectable storage', async () => {
    const user = userEvent.setup({ delay: null });
    const storage = createMemoryStorage();

    render(
      <ThemeProvider storage={storage} storageKey="test-theme">
        <ThemeProbe />
      </ThemeProvider>
    );

    expect(screen.getByTestId('current-theme')).toHaveTextContent('xuanzhi');
    expect(screen.getByTestId('is-dark')).toHaveTextContent('false');
    expect(screen.getByTestId('theme-count')).toHaveTextContent('4');
    expect(document.documentElement.dataset.theme).toBe('xuanzhi');

    const expected: Array<[ThemeId, boolean]> = [
      ['yaomo', true],
      ['minimal-light', false],
      ['minimal-dark', true],
      ['xuanzhi', false]
    ];

    for (const [themeId, darkFlag] of expected) {
      await user.click(screen.getByRole('button', { name: themeId }));
      expect(screen.getByTestId('current-theme')).toHaveTextContent(themeId);
      expect(screen.getByTestId('is-dark')).toHaveTextContent(String(darkFlag));
      expect(document.documentElement.dataset.theme).toBe(themeId);
      expect(storage.store['test-theme']).toBe(themeId);
    }
  });

  it('restores persisted theme from storage and cycles through all themes', async () => {
    const user = userEvent.setup({ delay: null });
    const storage = createMemoryStorage({ 'yijing-theme': 'minimal-dark' });

    render(
      <ThemeProvider storage={storage}>
        <ThemeProbe />
      </ThemeProvider>
    );

    expect(screen.getByTestId('current-theme')).toHaveTextContent('minimal-dark');
    expect(document.documentElement.dataset.theme).toBe('minimal-dark');

    await user.click(screen.getByRole('button', { name: 'cycle' }));
    expect(screen.getByTestId('current-theme')).toHaveTextContent('xuanzhi');

    await user.click(screen.getByRole('button', { name: 'cycle' }));
    expect(screen.getByTestId('current-theme')).toHaveTextContent('yaomo');
  });

  it('defines all 4 theme selectors and required semantic tokens in tokens.css with zero hardcoded hex in TSX components', () => {
    const tokensCss = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    for (const meta of THEME_LIST) {
      expect(tokensCss).toContain(`[data-theme="${meta.id}"]`);
    }
    for (const token of [
      '--surface-canvas',
      '--surface-rail',
      '--surface-panel',
      '--surface-elevated',
      '--ink-primary',
      '--ink-secondary',
      '--ink-muted',
      '--accent-primary',
      '--accent-secondary',
      '--accent-jade',
      '--accent-ochre',
      '--border-subtle',
      '--border-strong',
      '--moving-row-bg'
    ]) {
      expect(tokensCss).toContain(token);
    }

    const tsxFiles = collectTsxFiles(resolve(process.cwd(), 'src'));
    expect(tsxFiles.length).toBeGreaterThan(15);
    for (const file of tsxFiles) {
      const source = readFileSync(file, 'utf8');
      expect(source, `Hardcoded hex color found in ${file}`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
