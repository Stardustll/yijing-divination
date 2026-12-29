import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  TabsContent,
  useTheme,
  type ThemeId
} from '@yijing/ui';
import { Check } from 'lucide-react';

/**
 * 设置页 Tab 2：四套主题外观切换器（零硬编码颜色，纯 data-theme 实时预览色板）。
 *
 * @returns 主题外观标签页内容
 */
export function AppearanceTab() {
  const { theme, setTheme, themes } = useTheme();

  return (
    <TabsContent value="appearance">
      <Card>
        <CardHeader>
          <CardTitle>主题皮肤（四套正统与极简语义配色）</CardTitle>
          <CardDescription>
            即时生效并持久化到本地偏好，所有排盘 SVG、卦线与卡片自动随语义令牌切换
          </CardDescription>
        </CardHeader>
        <CardContent className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
          {themes.map((item) => {
            const selected = theme === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-theme-card={item.id}
                aria-pressed={selected}
                onClick={() => setTheme(item.id as ThemeId)}
                className={`flex flex-col gap-3 rounded-[var(--radius-panel)] border p-4 text-left transition-colors cursor-pointer ${
                  selected
                    ? 'border-accent-primary-border bg-accent-primary-soft shadow-subtle'
                    : 'border-border-subtle bg-surface-panel hover:border-border-strong'
                }`}
              >
                <div
                  data-theme={item.id}
                  className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-3 text-ink-primary"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-serif text-xs font-bold text-ink-primary">
                      乾为天 · 卦盘预览
                    </span>
                    <span className="rounded-full bg-accent-primary-solid px-2 py-0.5 text-[10px] text-accent-primary-fg">
                      世爻
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="h-3 flex-1 rounded-sm bg-ink-primary" />
                    <span className="h-3 w-8 rounded-sm bg-accent-primary-solid" />
                    <span className="h-3 w-8 rounded-sm bg-accent-secondary" />
                    <span className="h-3 w-6 rounded-sm bg-accent-jade" />
                    <span className="h-3 w-6 rounded-sm bg-accent-ochre" />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-serif text-sm font-bold text-ink-primary">{item.name}</div>
                    <div className="text-xs text-ink-muted">{item.description}</div>
                  </div>
                  {selected && (
                    <Badge tone="accent">
                      <Check className="h-3 w-3" />
                      <span>当前</span>
                    </Badge>
                  )}
                </div>
              </button>
            );
          })}
        </CardContent>
      </Card>
    </TabsContent>
  );
}
