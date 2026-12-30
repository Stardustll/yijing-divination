import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  CommandPalette,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  MobileBottomNav,
  RangeSlider,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  ToastProvider,
  useToast,
  type MobileNavItem
} from '../src';

function ToastProbe() {
  const { toast } = useToast();
  return (
    <Button
      onClick={() =>
        toast({
          title: '卦例已归档',
          description: '卷宗编号 YJ-2026-001',
          tone: 'good'
        })
      }
    >
      触发通知
    </Button>
  );
}

describe('Mobile UI hardening', () => {
  it('MobileBottomNav distributes 6 items equally without sticky and handles safe area, truncation, badges and press feedback', async () => {
    const user = userEvent.setup({ delay: null });
    const onSelect = vi.fn();
    const items: MobileNavItem[] = [
      { id: 'a', label: '卦盘', icon: <span>一</span>, badge: 3 },
      { id: 'b', label: '经传典籍', icon: <span>二</span> },
      { id: 'c', label: 'AI 解卦', icon: <span>三</span> },
      { id: 'd', label: '历史卷宗', icon: <span>四</span>, badge: '99+' },
      { id: 'e', label: '订阅管理', icon: <span>五</span> },
      { id: 'f', label: '系统设置', icon: <span>六</span> }
    ];

    render(<MobileBottomNav items={items} activeId="a" onSelect={onSelect} />);

    const nav = screen.getByRole('navigation', { name: '移动端工作台导航' });
    expect(nav.className).not.toContain('sticky');
    expect(nav.className).not.toContain('bottom-0');
    expect(nav.className).toContain('shrink-0');
    expect(nav.className).toContain('grid-flow-col');
    expect(nav.className).toContain('auto-cols-fr');
    expect(nav.className).toContain('safe-area-inset-bottom');

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(6);
    for (const button of buttons) {
      expect(button.className).toContain('min-w-0');
      expect(button.className).toContain('min-h-11');
      expect(button.className).toContain('active:scale-95');
    }

    expect(buttons[0]).toHaveAttribute('aria-current', 'page');
    expect(buttons[1]).not.toHaveAttribute('aria-current');

    for (const button of buttons) {
      const label = button.lastElementChild;
      expect(label?.className).toContain('truncate');
    }

    const badges = Array.from(nav.querySelectorAll('span')).filter((span) =>
      span.className.includes('pointer-events-none')
    );
    expect(badges).toHaveLength(2);
    for (const badge of badges) {
      expect(badge.className).toContain('overflow-hidden');
      expect(badge.className).toContain('max-w-9');
    }

    await user.click(buttons[2]);
    expect(onSelect).toHaveBeenCalledWith('c');
  });

  it('MobileBottomNav renders optional badgeCount with 99+ cap and omits zero count', () => {
    render(
      <MobileBottomNav
        items={[
          { id: 'cast', label: '起卦', icon: <span aria-hidden="true">一</span>, badgeCount: 0 },
          { id: 'ledger', label: '卦录', icon: <span aria-hidden="true">二</span>, badgeCount: 4 },
          { id: 'settings', label: '设置', icon: <span aria-hidden="true">三</span>, badgeCount: 120 }
        ]}
        activeId="cast"
        onSelect={() => {}}
      />
    );

    expect(screen.getByRole('button', { name: '起卦' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '卦录（4）' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '设置（99+）' })).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(screen.getByText('4').className).toContain('tabular-nums');
    expect(screen.getByText('99+')).toBeInTheDocument();
  });

  it('TabsList scrolls horizontally by default while keeping caller grid overrides', () => {
    const { rerender } = render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">本卦</TabsTrigger>
          <TabsTrigger value="b">变卦</TabsTrigger>
        </TabsList>
      </Tabs>
    );

    const list = screen.getByRole('tablist');
    expect(list.className).toContain('overflow-x-auto');
    expect(list.className).toContain('flex-nowrap');
    expect(list.className).toContain('whitespace-nowrap');
    expect(list.className).toContain('max-w-full');
    expect(list.className).toContain('[scrollbar-width:none]');
    expect(list.className).toContain('[&::-webkit-scrollbar]:hidden');

    const trigger = screen.getByRole('tab', { name: '本卦' });
    expect(trigger.className).toContain('shrink-0');
    expect(trigger.className).toContain('whitespace-nowrap');
    expect(trigger.className).toContain('pointer-coarse:min-h-11');
    expect(trigger.className).toContain('active:scale-[0.97]');

    rerender(
      <Tabs defaultValue="a">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="a">本卦</TabsTrigger>
          <TabsTrigger value="b">变卦</TabsTrigger>
        </TabsList>
      </Tabs>
    );
    const gridList = screen.getByRole('tablist');
    expect(gridList.className).toContain('grid');
    expect(gridList.className).toContain('grid-cols-2');
    expect(gridList.className).toContain('w-full');
    expect(gridList.className).not.toContain('inline-flex');
  });

  it('TabsList converts vertical wheel to horizontal scroll and shows pagination buttons on overflow', () => {
    render(
      <Tabs defaultValue="a">
        <TabsList data-testid="overflow-tabs" className="w-full justify-start">
          <TabsTrigger value="a">策略与准确度</TabsTrigger>
          <TabsTrigger value="b">主题外观</TabsTrigger>
          <TabsTrigger value="c">AI 服务配置</TabsTrigger>
          <TabsTrigger value="d">账号与头像</TabsTrigger>
          <TabsTrigger value="e">多通道同步</TabsTrigger>
          <TabsTrigger value="f">关于与典籍</TabsTrigger>
        </TabsList>
      </Tabs>
    );

    const list = screen.getByTestId('overflow-tabs');
    Object.defineProperty(list, 'clientWidth', { value: 300, configurable: true });
    Object.defineProperty(list, 'scrollWidth', { value: 640, configurable: true });
    Object.defineProperty(list, 'scrollLeft', { value: 0, writable: true, configurable: true });

    // 触发 resize 使 overflow 状态生效，初始仅显示向右翻页按钮
    fireEvent(window, new Event('resize'));
    expect(screen.queryByRole('button', { name: '向左滚动标签栏' })).not.toBeInTheDocument();
    const nextBtn = screen.getByRole('button', { name: '向右滚动标签栏' });

    // 鼠标纵向滚轮转换为横向滚动
    fireEvent.wheel(list, { deltaY: 120, deltaX: 0 });
    expect(list.scrollLeft).toBe(120);

    // 滚动离开起点后左右按钮均可见
    const prevBtn = screen.getByRole('button', { name: '向左滚动标签栏' });
    expect(prevBtn).toBeInTheDocument();

    // 点击向右翻页按钮平滑滚动（jsdom 无 scrollTo，走 scrollLeft 兜底）
    fireEvent.click(nextBtn);
    expect(list.scrollLeft).toBe(315);

    // 点击向左翻页按钮回退
    fireEvent.click(prevBtn);
    expect(list.scrollLeft).toBe(120);

    // 滚到最右侧时隐藏向右按钮
    list.scrollLeft = 340;
    fireEvent.scroll(list);
    expect(screen.queryByRole('button', { name: '向右滚动标签栏' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '向左滚动标签栏' })).toBeInTheDocument();
  });

  it('DialogContent constrains height with dvh fallback, scrolls with overscroll containment, and enlarges close target', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>校验确认</DialogTitle>
            <DialogDescription>核对干支历法无误后继续。</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('max-h-[calc(100vh-1.5rem)]');
    expect(dialog.className).toContain('supports-[height:100dvh]:max-h-[calc(100dvh-1.5rem)]');
    expect(dialog.className).toContain('p-4');
    expect(dialog.className).toContain('sm:p-6');
    expect(dialog.className).toContain('overflow-y-auto');
    expect(dialog.className).toContain('overscroll-contain');

    const close = screen.getByRole('button', { name: '关闭对话框' });
    expect(close.className).toContain('h-9');
    expect(close.className).toContain('pointer-coarse:h-11');
    expect(close.className).toContain('pointer-coarse:w-11');
    expect(close.className).toContain('active:scale-95');
  });

  it('Card uses compact mobile padding and typography while restoring desktop spacing at sm', () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle>移动端卡片</CardTitle>
        </CardHeader>
        <CardContent>正文内容</CardContent>
        <CardFooter>底部操作</CardFooter>
      </Card>
    );

    const title = screen.getByRole('heading', { name: '移动端卡片' });
    expect(title.className).toContain('text-sm');
    expect(title.className).toContain('sm:text-base');
    expect(title.parentElement?.className).toContain('px-3');
    expect(title.parentElement?.className).toContain('sm:px-5');
    expect(screen.getByText('正文内容').className).toContain('px-3');
    expect(screen.getByText('正文内容').className).toContain('sm:px-5');
    expect(screen.getByText('底部操作').className).toContain('px-3');
    expect(screen.getByText('底部操作').className).toContain('sm:px-5');
  });

  it('SheetContent adds dvh max height, safe-area padding, overscroll containment and desktop side restoration', () => {
    const { unmount } = render(
      <Sheet open>
        <SheetContent side="bottom" responsive>
          <SheetHeader>
            <SheetTitle>经典释义抽屉</SheetTitle>
            <SheetDescription>源自《增删卜易》。</SheetDescription>
          </SheetHeader>
        </SheetContent>
      </Sheet>
    );

    const responsiveSheet = screen.getByRole('dialog');
    expect(responsiveSheet.className).toContain('max-h-[85vh]');
    expect(responsiveSheet.className).toContain('supports-[height:100dvh]:max-h-[85dvh]');
    expect(responsiveSheet.className).toContain('safe-area-inset-bottom');
    expect(responsiveSheet.className).toContain('overflow-y-auto');
    expect(responsiveSheet.className).toContain('overscroll-contain');
    expect(responsiveSheet.className).toContain('md:max-h-none');
    expect(responsiveSheet.className).toContain('md:inset-y-0');
    expect(responsiveSheet.className).toContain('md:max-w-md');
    expect(responsiveSheet.className).toContain('md:pb-6');

    const close = screen.getByRole('button', { name: '关闭抽屉' });
    expect(close.className).toContain('pointer-coarse:h-11');
    expect(close.className).toContain('pointer-coarse:w-11');
    expect(close.className).toContain('active:scale-95');
    unmount();

    render(
      <Sheet open>
        <SheetContent side="top">
          <SheetHeader>
            <SheetTitle>顶部抽屉</SheetTitle>
          </SheetHeader>
        </SheetContent>
      </Sheet>
    );
    const topSheet = screen.getByRole('dialog');
    expect(topSheet.className).toContain('safe-area-inset-top');
    expect(topSheet.className).toContain('supports-[height:100dvh]:max-h-[85dvh]');
  });

  it('coarse-pointer touch targets cover Button, Input, Select, Switch, RangeSlider reset and active feedback', () => {
    render(
      <div>
        <Button aria-label="小按钮" size="sm">
          小
        </Button>
        <Button aria-label="中按钮">中</Button>
        <Button aria-label="图标按钮" size="icon">
          ×
        </Button>
        <Input aria-label="输入" />
        <Select>
          <SelectTrigger aria-label="选择">
            <SelectValue />
          </SelectTrigger>
        </Select>
        <Switch aria-label="开关" />
        <RangeSlider
          label="权重"
          value={1.5}
          defaultValue={1}
          min={0.5}
          max={2}
          onChange={() => undefined}
        />
      </div>
    );

    const small = screen.getByRole('button', { name: '小按钮' });
    expect(small.className).toContain('pointer-coarse:h-10');
    expect(small.className).toContain('active:scale-[0.97]');

    const medium = screen.getByRole('button', { name: '中按钮' });
    expect(medium.className).toContain('pointer-coarse:h-11');
    expect(medium.className).toContain('active:scale-[0.97]');

    const icon = screen.getByRole('button', { name: '图标按钮' });
    expect(icon.className).toContain('pointer-coarse:h-11');
    expect(icon.className).toContain('pointer-coarse:w-11');

    expect(screen.getByLabelText('输入').className).toContain('pointer-coarse:h-11');

    const selectTrigger = screen.getByRole('combobox', { name: '选择' });
    expect(selectTrigger.className).toContain('pointer-coarse:h-11');
    expect(selectTrigger.className).toContain('active:bg-surface-elevated');
    expect(selectTrigger.className).toContain('overflow-hidden');
    expect(selectTrigger.className).toContain('[&>span]:truncate');

    const toggle = screen.getByRole('switch', { name: '开关' });
    expect(toggle.className).toContain('h-5');
    expect(toggle.className).toContain('w-9');
    expect(toggle.className).toContain('before:-inset-2.5');
    expect(toggle.className).toContain('relative');

    const reset = screen.getByRole('button', { name: '复位权重' });
    expect(reset.className).toContain('before:-inset-3');
    expect(reset.className).toContain('pointer-coarse:before:-inset-4');
    expect(reset.className).toContain('active:scale-90');
  });

  it('SelectTrigger truncates long values and SelectContent caps viewport width', () => {
    render(
      <Select defaultValue="long">
        <SelectTrigger aria-label="长文本渠道">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="long">DeepSeek 超长渠道名称示例（deepseek-chat-long-context）</SelectItem>
        </SelectContent>
      </Select>
    );

    const trigger = screen.getByRole('combobox', { name: '长文本渠道' });
    expect(trigger.className).toContain('overflow-hidden');
    expect(trigger.className).toContain('[&>span]:min-w-0');
    expect(trigger.className).toContain('[&>span]:flex-1');
    expect(trigger.className).toContain('[&>span]:truncate');
    expect(trigger.className).toContain('[&>span]:text-left');

    // 打开下拉（fireEvent 规避 jsdom 缺失 pointer capture API），SelectContent 经 Portal 渲染
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const content = document.querySelector('[role="listbox"]')?.closest('div');
    expect(content).not.toBeNull();
    expect(content!.className).toContain('max-w-[calc(100vw-1.5rem)]');
  });

  it('Toast viewport sits above mobile bottom nav with safe area, restores desktop placement, and enlarges close target', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ToastProvider>
        <ToastProbe />
      </ToastProvider>
    );

    await user.click(screen.getByRole('button', { name: '触发通知' }));
    const title = await screen.findByText('卦例已归档');
    const toastRoot = title.closest('li');
    expect(toastRoot).not.toBeNull();
    expect(toastRoot!.className).toContain('max-h-[calc(100vh-8rem)]');
    expect(toastRoot!.className).toContain('supports-[height:100dvh]:max-h-[calc(100dvh-8rem)]');
    expect(toastRoot!.className).toContain('overflow-y-auto');
    expect(toastRoot!.className).toContain('overscroll-contain');

    const viewport = toastRoot!.parentElement!;
    expect(viewport.className).toContain('inset-x-3');
    expect(viewport.className).toContain('safe-area-inset-bottom');
    expect(viewport.className).toContain('supports-[height:100dvh]:max-h-[calc(100dvh-6rem)]');
    expect(viewport.className).toContain('md:inset-x-auto');
    expect(viewport.className).toContain('md:right-4');
    expect(viewport.className).toContain('md:bottom-4');
    expect(viewport.className).toContain('md:max-w-sm');

    const close = screen.getByRole('button', { name: '关闭通知' });
    expect(close.className).toContain('h-9');
    expect(close.className).toContain('pointer-coarse:h-11');
    expect(close.className).toContain('pointer-coarse:w-11');
    expect(close.className).toContain('active:scale-95');
  });

  it('CommandPalette adapts top offset and height to mobile/dvh and provides touch-sized option rows', () => {
    render(
      <CommandPalette
        defaultOpen
        enableGlobalShortcut={false}
        commands={[
          {
            id: 'cast',
            label: '新建六爻摇卦',
            group: '起卦',
            onSelect: () => undefined
          }
        ]}
      />
    );

    const panel = screen.getByRole('dialog', { name: '快捷命令面板' });
    expect(panel.className).toContain('top-[max(0.75rem,env(safe-area-inset-top,0px))]');
    expect(panel.className).toContain('max-h-[calc(100vh-3rem)]');
    expect(panel.className).toContain('supports-[height:100dvh]:max-h-[calc(100dvh-3rem)]');
    expect(panel.className).toContain('md:top-[18%]');
    expect(panel.className).toContain('md:supports-[height:100dvh]:max-h-[calc(82dvh-2rem)]');

    const list = screen.getByRole('listbox');
    expect(list.className).toContain('max-h-[min(20rem,55vh)]');
    expect(list.className).toContain('supports-[height:100dvh]:max-h-[min(20rem,55dvh)]');
    expect(list.className).toContain('overscroll-contain');

    const option = screen.getByRole('option', { name: /新建六爻摇卦/ });
    expect(option.className).toContain('pointer-coarse:min-h-11');
    expect(option.className).toContain('active:scale-[0.99]');
  });

  it('exports ./base.css and copies it during build, with index.css importing shared base styles', () => {
    const root = process.cwd();
    const baseCss = readFileSync(resolve(root, 'src/styles/base.css'), 'utf8');
    expect(baseCss).toContain('@layer base');
    expect(baseCss).toContain('body {');
    expect(baseCss).toContain('background-color: var(--surface-canvas)');
    expect(baseCss).toContain('select option');
    expect(baseCss).toContain('::-webkit-scrollbar');
    expect(baseCss).toContain('.yijing-range');
    expect(baseCss).toContain('.yijing-range::-webkit-slider-thumb');

    const indexCss = readFileSync(resolve(root, 'src/styles/index.css'), 'utf8');
    expect(indexCss).toContain('@import "./tokens.css";');
    expect(indexCss).toContain('@import "./base.css";');

    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      version: string;
      exports: Record<string, unknown>;
      files: string[];
    };
    const rootPkg = JSON.parse(readFileSync(resolve(root, '../../package.json'), 'utf8')) as {
      version: string;
    };
    expect(pkg.version).toBe(rootPkg.version);
    expect(pkg.exports['./base.css']).toEqual({
      development: './src/styles/base.css',
      style: './dist/styles/base.css',
      default: './dist/styles/base.css'
    });
    expect(pkg.exports['./tokens.css']).toEqual({
      development: './src/styles/tokens.css',
      style: './dist/styles/tokens.css',
      default: './dist/styles/tokens.css'
    });
    expect(pkg.files).toContain('src/styles');

    const tsupConfig = readFileSync(resolve(root, 'tsup.config.ts'), 'utf8');
    expect(tsupConfig).toContain("resolve('src/styles/base.css')");
    expect(tsupConfig).toContain("resolve('dist/styles/base.css')");

    const appEntries = [
      '../../apps/web/src/styles.css',
      '../../apps/mobile/src/styles/mobile.css',
      '../../apps/desktop/src/styles.css'
    ];
    for (const entry of appEntries) {
      const appCss = readFileSync(resolve(root, entry), 'utf8');
      const tokensIndex = appCss.indexOf('@import "@yijing/ui/tokens.css";');
      const baseIndex = appCss.indexOf('@import "@yijing/ui/base.css";');
      expect(tokensIndex, `tokens.css import missing in ${entry}`).toBeGreaterThanOrEqual(0);
      expect(baseIndex, `base.css import missing in ${entry}`).toBeGreaterThanOrEqual(0);
      expect(baseIndex, `base.css must come after tokens.css in ${entry}`).toBeGreaterThan(tokensIndex);
    }
  });
});
