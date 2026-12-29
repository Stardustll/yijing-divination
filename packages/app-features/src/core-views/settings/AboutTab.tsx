import { getMeta } from '@yijing/core';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  TabsContent,
  useToast
} from '@yijing/ui';
import { ExternalLink, FolderOpen } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { AppHostAdapter, HostAuthState } from '../../host/types';

const META = getMeta();
const GITHUB_REPO_URL = 'https://github.com/Stardustll/yijing-divination';
const GITHUB_DOCS_URL = 'https://github.com/Stardustll/yijing-divination#readme';
const GITHUB_SKILLS_URL = 'https://github.com/Stardustll/yijing-divination-skill';

/** AboutTab 组件属性。 */
export interface AboutTabProps {
  host: AppHostAdapter;
  authState: HostAuthState;
}

/**
 * 设置页 Tab 6：关于软件与三派典籍底座（严格零 CLI、零 Skill 安装器，仅保留静态外链）。
 *
 * @param props 宿主适配器与鉴权态
 * @returns 关于与典籍标签页内容
 */
export function AboutTab({ host, authState }: AboutTabProps) {
  const { toast } = useToast();
  const handleExternalClick = (event: MouseEvent<HTMLAnchorElement>, url: string) => {
    if (!host.openExternalUrl) return;
    event.preventDefault();
    void host.openExternalUrl(url);
  };

  const handleOpenDataDir = async () => {
    if (!host.openDataDir) return;
    try {
      await host.openDataDir();
      toast({ title: '已打开本地数据目录', tone: 'good' });
    } catch (err) {
      toast({
        title: '打开数据目录失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  return (
    <TabsContent value="about" className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>关于易道卷宗 v{host.appVersion}</CardTitle>
          <CardDescription>
            跨平台正统易学排盘与典籍研习工作台（京房纳甲六爻 · 梅花易数 · 周易古筮）
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="accent">运行终端：{host.platform.toUpperCase()}</Badge>
            <Badge tone={authState.connected ? 'good' : 'neutral'}>
              连接模式：
              {authState.connected
                ? `在线协作模式${authState.serverUrl ? `（${authState.serverUrl}）` : ''}`
                : '纯离线本地优先模式'}
            </Badge>
            <Badge tone="info">软件版本：v{host.appVersion}</Badge>
          </div>
          <p className="leading-relaxed text-ink-secondary">
            本软件坚持纯粹典籍研习与理性决策辅助定位：核心天文历法、六十四卦经传、三派排盘引擎均在端侧确定性运行，
            支持全离线隐私留存或通过自建服务器、WebDAV、S3 端到端加密同步。
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => handleExternalClick(e, GITHUB_REPO_URL)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-1.5 font-medium text-ink-primary transition-colors hover:border-border-strong hover:text-accent-primary"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>本项目开源仓库（GitHub）</span>
            </a>
            <a
              href={GITHUB_SKILLS_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => handleExternalClick(e, GITHUB_SKILLS_URL)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-1.5 font-medium text-ink-primary transition-colors hover:border-border-strong hover:text-accent-secondary"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>独立易学 Skills 仓库（GitHub）</span>
            </a>
            <a
              href={GITHUB_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => handleExternalClick(e, GITHUB_DOCS_URL)}
              className="inline-flex items-center gap-1.5 self-center font-medium text-accent-secondary hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>查阅 GitHub 在线使用文档与开源说明</span>
            </a>
            {host.openDataDir && (
              <Button size="sm" variant="outline" onClick={() => void handleOpenDataDir()}>
                <FolderOpen className="h-3.5 w-3.5" />
                <span>打开本地数据目录</span>
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>核心参考文献与三派古籍底座</CardTitle>
        </CardHeader>
        <CardContent className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
          {META.classics.map((book) => (
            <div
              key={book.title}
              className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-serif font-bold text-ink-primary">{book.title}</span>
                <Badge tone="neutral">{book.tradition}</Badge>
              </div>
              <div className="mt-0.5 text-[11px] text-ink-muted">{book.author}</div>
              <p className="mt-1 text-ink-secondary">{book.role}</p>
            </div>
          ))}
        </CardContent>
      </Card>
    </TabsContent>
  );
}
