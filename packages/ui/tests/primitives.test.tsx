import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  ToastProvider,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useToast
} from '../src';

function ToastTriggerProbe() {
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
      触发轻提示
    </Button>
  );
}

describe('UI Primitives', () => {
  it('renders Card, Badge, Input, Textarea, Switch, Tabs, Separator, ScrollArea, and Select cleanly', async () => {
    const user = userEvent.setup({ delay: null });

    render(
      <Card>
        <CardHeader>
          <CardTitle>卷宗详情</CardTitle>
          <CardDescription>现代语义组件冒烟测试</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Badge tone="good">旺相</Badge>
          <Input aria-label="占问" placeholder="输入所占之事" />
          <Textarea aria-label="外应记录" placeholder="记录当下外应" />
          <Switch aria-label="真太阳时开关" />
          <Separator />
          <ScrollArea className="h-16">
            <div>滚动卷宗正文</div>
          </ScrollArea>
          <Select defaultValue="liuyao">
            <SelectTrigger aria-label="选择派别">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="liuyao">六爻</SelectItem>
              <SelectItem value="meihua">梅花</SelectItem>
            </SelectContent>
          </Select>
          <Tabs defaultValue="t1">
            <TabsList>
              <TabsTrigger value="t1">本卦</TabsTrigger>
              <TabsTrigger value="t2">变卦</TabsTrigger>
            </TabsList>
            <TabsContent value="t1">本卦内容</TabsContent>
            <TabsContent value="t2">变卦内容</TabsContent>
          </Tabs>
        </CardContent>
        <CardFooter>
          <Button variant="outline">关闭</Button>
        </CardFooter>
      </Card>
    );

    expect(screen.getByText('卷宗详情')).toBeInTheDocument();
    expect(screen.getByText('旺相')).toBeInTheDocument();

    await user.type(screen.getByLabelText('占问'), '问求职面试');
    expect(screen.getByLabelText('占问')).toHaveValue('问求职面试');

    const sw = screen.getByRole('switch', { name: '真太阳时开关' });
    await user.click(sw);
    expect(sw).toHaveAttribute('data-state', 'checked');

    await user.click(screen.getByRole('tab', { name: '变卦' }));
    expect(screen.getByText('变卦内容')).toBeInTheDocument();
  });

  it('opens Dialog, Sheet, Tooltip, and emits Toast notification via useToast', async () => {
    const user = userEvent.setup({ delay: null });

    render(
      <TooltipProvider>
        <ToastProvider>
          <Dialog>
            <DialogTrigger asChild>
              <Button>打开弹窗</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>校验确认</DialogTitle>
                <DialogDescription>核对干支历法无误后继续。</DialogDescription>
              </DialogHeader>
            </DialogContent>
          </Dialog>

          <Sheet>
            <SheetTrigger asChild>
              <Button variant="secondary">打开抽屉</Button>
            </SheetTrigger>
            <SheetContent side="right" responsive>
              <SheetHeader>
                <SheetTitle>经典释义抽屉</SheetTitle>
                <SheetDescription>源自《增删卜易》与《易学启蒙》。</SheetDescription>
              </SheetHeader>
            </SheetContent>
          </Sheet>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost">规则提示</Button>
            </TooltipTrigger>
            <TooltipContent>月建冲爻为月破</TooltipContent>
          </Tooltip>

          <ToastTriggerProbe />
        </ToastProvider>
      </TooltipProvider>
    );

    await user.click(screen.getByRole('button', { name: '打开弹窗' }));
    expect(screen.getByText('校验确认')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '关闭对话框' }));

    await user.click(screen.getByRole('button', { name: '打开抽屉' }));
    expect(screen.getByText('经典释义抽屉')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '关闭抽屉' }));

    await user.click(screen.getByRole('button', { name: '触发轻提示' }));
    expect(screen.getByText('卦例已归档')).toBeInTheDocument();
    expect(screen.getByText('卷宗编号 YJ-2026-001')).toBeInTheDocument();
  });
});
