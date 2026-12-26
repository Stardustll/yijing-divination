import { exportChartHtml, getMeta, type ChartResult } from '@yijing/core';
import type {
  CategoryId,
  DivinationMode,
  ReadingFollowUpFilter,
  ReadingRecord,
  ReadingSort,
  VerificationOutcome
} from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  useToast
} from '@yijing/ui';
import {
  CheckCircle,
  Download,
  ExternalLink,
  FileDown,
  FileUp,
  LayoutGrid,
  List,
  Search,
  Trash2
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppHostAdapter } from '../host/types';
import { triggerBrowserDownload } from '../lib/archive';
import { METHOD_LABELS, OUTCOME_META, SCHOOL_SHORT_LABELS } from '../lib/labels';

/** LedgerView 卦录卷宗页属性。 */
export interface LedgerViewProps {
  host: AppHostAdapter;
  onOpenReading: (chart: ChartResult) => void;
}

const META = getMeta();

/**
 * 卦录卷宗管理视图：多条件筛选排序（流派/门类/验卦结果/AI 追问态/关键词）、
 * 卡片/时间线双视图切换、快捷验卦标记、`.yijing` 档案导入导出及古典卷宗 HTML 打印导出。
 *
 * @param props 宿主适配器与打开盘面回调
 * @returns 卦录卷宗视图
 */
export function LedgerView({ host, onOpenReading }: LedgerViewProps) {
  const { toast } = useToast();
  const [items, setItems] = useState<ReadingRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const [mode, setMode] = useState<DivinationMode | ''>('');
  const [category, setCategory] = useState<CategoryId | ''>('');
  const [outcome, setOutcome] = useState<VerificationOutcome | ''>('');
  const [followUp, setFollowUp] = useState<ReadingFollowUpFilter>('all');
  const [sort, setSort] = useState<ReadingSort>('created_desc');
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'cards' | 'timeline'>('cards');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadReadings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await host.storage.listReadings({
        mode: mode || undefined,
        category: category || undefined,
        outcome: outcome || undefined,
        followUp,
        sort,
        search: search.trim() || undefined,
        limit: 100
      });
      setItems(res.items);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  }, [category, followUp, host.storage, mode, outcome, search, sort]);

  useEffect(() => {
    void loadReadings();
  }, [loadReadings]);

  const handleOpen = async (chartId: string) => {
    const detail = await host.storage.getReadingDetail(chartId);
    if (!detail) {
      toast({ title: '未找到完整盘面数据', tone: 'warn' });
      return;
    }
    onOpenReading(detail.chart as unknown as ChartResult);
  };

  const handleQuickVerify = async (chartId: string, nextOutcome: VerificationOutcome) => {
    await host.storage.upsertVerification(chartId, {
      outcome: nextOutcome,
      accuracyScore: nextOutcome === 'accurate' ? 5 : nextOutcome === 'partial' ? 3 : 1,
      timingMatch: nextOutcome === 'accurate' ? 'exact' : 'na',
      actualEvent: '',
      feedbackTags: [],
      userNotes: ''
    });
    toast({ title: `已快速标记为「${OUTCOME_META[nextOutcome].label}」`, tone: 'good' });
    await loadReadings();
  };

  const handleExportHtml = async (chartId: string) => {
    const detail = await host.storage.getReadingDetail(chartId);
    if (!detail) return;
    const chart = detail.chart as unknown as ChartResult;
    const html = exportChartHtml(chart, {
      interpretations: detail.interpretations.map((i) => ({
        role: i.role,
        content: i.content,
        providerName: i.providerName,
        model: i.model
      })),
      verification: detail.verification
        ? {
            outcome: detail.verification.outcome,
            accuracyScore: detail.verification.accuracyScore ?? undefined,
            timingMatch: detail.verification.timingMatch,
            feedbackTags: detail.verification.feedbackTags,
            actualEvent: detail.verification.actualEvent,
            userNotes: detail.verification.userNotes
          }
        : null
    });
    triggerBrowserDownload(`${chartId}.html`, html, 'text/html;charset=utf-8');
    toast({ title: `已导出卷宗 ${chartId}.html`, tone: 'good' });
  };

  const handleDelete = async (chartId: string) => {
    await host.storage.deleteReading(chartId);
    toast({ title: `已归档删除 ${chartId}`, tone: 'neutral' });
    await loadReadings();
  };

  const handleExportArchive = async () => {
    const archive = await host.syncBridge.exportArchive({ scope: 'full', includeAiKeys: false });
    const stamp = new Date().toISOString().slice(0, 10);
    triggerBrowserDownload(
      `yijing-archive-${stamp}.yijing`,
      JSON.stringify(archive, null, 2),
      'application/json;charset=utf-8'
    );
    toast({ title: '已导出 .yijing 便携档案', tone: 'good' });
  };

  const handleImportArchiveFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const summary = await host.syncBridge.importArchive(parsed);
      toast({
        title: '档案导入完成',
        description: `导入 ${summary.readings} 份卦录、${summary.verifications} 条验卦与 ${summary.interpretations} 条解卦`,
        tone: 'good'
      });
      await loadReadings();
    } catch (err) {
      toast({
        title: '档案导入失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl font-bold tracking-wide text-ink-primary">卦录卷宗</h1>
          <p className="mt-0.5 text-xs text-ink-muted">共收录 {total} 份历史卦盘，支持验卦回溯与离线便携档案</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={handleExportArchive}>
            <FileDown className="h-3.5 w-3.5" />
            <span>导出 .yijing</span>
          </Button>
          <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
            <FileUp className="h-3.5 w-3.5" />
            <span>导入档案</span>
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".yijing,.json,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportArchiveFile(file);
              e.target.value = '';
            }}
          />
          <div className="inline-flex rounded-[var(--radius-control)] border border-border-subtle bg-surface-rail p-0.5">
            <Button
              size="sm"
              variant={viewMode === 'cards' ? 'primary' : 'ghost'}
              onClick={() => setViewMode('cards')}
              aria-label="卡片视图"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant={viewMode === 'timeline' ? 'primary' : 'ghost'}
              onClick={() => setViewMode('timeline')}
              aria-label="时间线视图"
            >
              <List className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </header>

      {/* 多维筛选工具栏 */}
      <Card>
        <CardContent className="grid gap-2.5 p-3 md:grid-cols-6">
          <div className="relative md:col-span-2">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-ink-muted" />
            <Input
              aria-label="搜索卦录"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索占问、卦名或原盘编号…"
              className="pl-8"
            />
          </div>

          <select
            aria-label="按流派筛选"
            value={mode}
            onChange={(e) => setMode(e.target.value as DivinationMode | '')}
            className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-2.5 text-xs text-ink-primary"
          >
            <option value="">全部流派</option>
            <option value="liuyao">六爻</option>
            <option value="meihua">梅花</option>
            <option value="zhouyi">周易</option>
          </select>

          <select
            aria-label="按门类筛选"
            value={category}
            onChange={(e) => setCategory(e.target.value as CategoryId | '')}
            className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-2.5 text-xs text-ink-primary"
          >
            <option value="">全部门类</option>
            {META.categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          <select
            aria-label="按验卦结论筛选"
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as VerificationOutcome | '')}
            className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-2.5 text-xs text-ink-primary"
          >
            <option value="">全部验卦状态</option>
            <option value="pending">待验</option>
            <option value="accurate">准确应验</option>
            <option value="partial">部分应验</option>
            <option value="inaccurate">存在偏差</option>
          </select>

          <select
            aria-label="排序与追问筛选"
            value={`${sort}|${followUp}`}
            onChange={(e) => {
              const [s, f] = e.target.value.split('|');
              setSort(s as ReadingSort);
              setFollowUp(f as ReadingFollowUpFilter);
            }}
            className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-2.5 text-xs text-ink-primary"
          >
            <option value="created_desc|all">最新起卦 · 全部</option>
            <option value="created_asc|all">最早起卦 · 全部</option>
            <option value="verified_desc|all">最近验卦 · 全部</option>
            <option value="created_desc|needs_verification">待验复盘优先</option>
            <option value="created_desc|with_ai">已有 AI 解卦</option>
            <option value="created_desc|with_followup">已有同盘追问</option>
          </select>
        </CardContent>
      </Card>

      {loading ? (
        <div className="py-12 text-center text-sm text-ink-muted">正在加载卦录卷宗…</div>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-ink-muted">
            暂无符合条件的卦录记录
          </CardContent>
        </Card>
      ) : (
        <div
          data-ledger-view={viewMode}
          className={
            viewMode === 'cards'
              ? 'grid gap-3 md:grid-cols-2'
              : 'relative flex flex-col gap-3 border-l-2 border-border-strong pl-4'
          }
        >
          {items.map((item) => {
            const verOutcome = item.verification?.outcome ?? 'pending';
            const outcomeMeta = OUTCOME_META[verOutcome];
            return (
              <Card key={item.chartId} className="flex flex-col justify-between">
                <CardContent className="flex flex-col gap-2.5 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="accent">{SCHOOL_SHORT_LABELS[item.mode]}</Badge>
                      <Badge tone="neutral">{item.categoryName}</Badge>
                      <Badge tone={outcomeMeta.tone}>{outcomeMeta.label}</Badge>
                      {item.hasAiInterpretation && <Badge tone="info">AI 解读</Badge>}
                    </div>
                    <span className="font-mono text-[11px] text-ink-muted">
                      {item.createdAt.slice(0, 16).replace('T', ' ')}
                    </span>
                  </div>

                  <div>
                    <h3 className="font-serif text-base font-bold text-ink-primary">
                      {item.benName}
                      {item.bianName ? ` 之 ${item.bianName}` : '（六静卦）'}
                    </h3>
                    <p className="mt-0.5 text-xs text-ink-secondary">
                      {item.question || '（无具体占问）'} · {METHOD_LABELS[item.method]} ·{' '}
                      <span className="font-mono">{item.chartId}</span>
                    </p>
                  </div>

                  {item.ruleSummary && (
                    <p className="line-clamp-2 text-xs leading-relaxed text-ink-muted">
                      {item.ruleSummary}
                    </p>
                  )}

                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <Button size="sm" variant="primary" onClick={() => void handleOpen(item.chartId)}>
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>打开工作台</span>
                      </Button>
                      {verOutcome === 'pending' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void handleQuickVerify(item.chartId, 'accurate')}
                        >
                          <CheckCircle className="h-3.5 w-3.5" />
                          <span>快捷标验</span>
                        </Button>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`导出 ${item.chartId} HTML`}
                        onClick={() => void handleExportHtml(item.chartId)}
                      >
                        <Download className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`删除 ${item.chartId}`}
                        onClick={() => void handleDelete(item.chartId)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
