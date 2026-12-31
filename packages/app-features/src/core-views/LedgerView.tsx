import { exportChartHtml, getMeta, type ChartResult } from '@yijing/core';
import type {
  CategoryId,
  DivinationMode,
  ReadingFollowUpFilter,
  ReadingRecord,
  ReadingSort,
  TimingMatch,
  VerificationAnalytics,
  VerificationOutcome
} from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Textarea,
  useToast
} from '@yijing/ui';
import {
  BarChart3,
  BellRing,
  CheckCircle,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  FileDown,
  FileText,
  FileUp,
  LayoutGrid,
  List,
  Search,
  SlidersHorizontal,
  Star,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArchiveTransferDialog } from '../components/ArchiveTransferDialog';
import type { AppHostAdapter } from '../host/types';
import { triggerBrowserDownload } from '../lib/archive';
import {
  METHOD_LABELS,
  OUTCOME_META,
  SCHOOL_LABELS,
  SCHOOL_SHORT_LABELS,
  TIMING_MATCH_LABELS
} from '../lib/labels';
import { buildMarkdownReport } from '../lib/markdownReport';

/** LedgerView 卦录卷宗页属性。 */
export interface LedgerViewProps {
  host: AppHostAdapter;
  onOpenReading: (chart: ChartResult) => void;
  refreshKey?: number;
  /** 待验提醒变更（顺延、清除、验卦、删除、导入）后通知外层壳同步角标。 */
  onRemindersChanged?: () => void;
}

const META = getMeta();
const PAGE_SIZE = 30;
const DUE_PREVIEW_LIMIT = 20;

function formatLocalIsoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function addDaysToToday(days: number): string {
  const next = new Date();
  next.setHours(12, 0, 0, 0);
  next.setDate(next.getDate() + days);
  return formatLocalIsoDate(next);
}

function describeDueStatus(
  remindAt: string | null | undefined,
  todayIso: string
): { label: string; tone: 'warn' | 'danger' } {
  if (!remindAt) return { label: '今日到期', tone: 'warn' };
  const [ry, rm, rd] = remindAt.slice(0, 10).split('-').map(Number);
  const [ty, tm, td] = todayIso.split('-').map(Number);
  if (!ry || !rm || !rd || !ty || !tm || !td) return { label: '今日到期', tone: 'warn' };
  const diffDays = Math.round(
    (Date.UTC(ty, tm - 1, td) - Date.UTC(ry, rm - 1, rd)) / 86_400_000
  );
  if (diffDays <= 0) return { label: '今日到期', tone: 'warn' };
  return { label: `已逾期 ${diffDays} 天`, tone: 'danger' };
}

function accuracyBarToneClass(rate: number, verified: number): string {
  if (verified === 0) return 'bg-border-strong';
  if (rate >= 0.7) return 'bg-accent-jade';
  if (rate >= 0.4) return 'bg-accent-ochre';
  return 'bg-accent-primary';
}

function parseBatchTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\s,，]+/)
        .map((item) => item.trim().slice(0, 32))
        .filter(Boolean)
    )
  );
}

/**
 * 卦录卷宗管理视图：多条件筛选排序（流派/门类/验卦结果/AI 追问态/关键词）、
 * 到期待验提醒条、准确率洞察、批量管理（打标/星标/导出 MD/删除）、卡片/时间线双视图切换与 `.yijing` 档案导入导出。
 *
 * @param props 宿主适配器、打开盘面回调、外部刷新键与提醒变更回调
 * @returns 卦录卷宗视图
 */
export function LedgerView({
  host,
  onOpenReading,
  refreshKey = 0,
  onRemindersChanged
}: LedgerViewProps) {
  const { toast } = useToast();
  const [items, setItems] = useState<ReadingRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [analytics, setAnalytics] = useState<VerificationAnalytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ReadingRecord | null>(null);
  const [verifyTarget, setVerifyTarget] = useState<ReadingRecord | null>(null);
  const [draftOutcome, setDraftOutcome] = useState<Exclude<VerificationOutcome, 'pending'> | null>(null);
  const [draftScore, setDraftScore] = useState<number | null>(null);
  const [scoreTouched, setScoreTouched] = useState(false);
  const [draftTiming, setDraftTiming] = useState<TimingMatch>('na');
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [draftActualEvent, setDraftActualEvent] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [savingVerify, setSavingVerify] = useState(false);

  const [mode, setMode] = useState<DivinationMode | ''>('');
  const [category, setCategory] = useState<CategoryId | ''>('');
  const [outcome, setOutcome] = useState<VerificationOutcome | ''>('');
  const [followUp, setFollowUp] = useState<ReadingFollowUpFilter>('all');
  const [sort, setSort] = useState<ReadingSort>('created_desc');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);
  const [dueRemindOnly, setDueRemindOnly] = useState(false);
  const [tagFilter, setTagFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dueCount, setDueCount] = useState(0);
  const [dueItems, setDueItems] = useState<ReadingRecord[]>([]);
  const [dueExpanded, setDueExpanded] = useState(true);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [batchTagDraft, setBatchTagDraft] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [insightsExpanded, setInsightsExpanded] = useState(false);
  const [viewMode, setViewMode] = useState<'cards' | 'timeline'>('cards');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const reqIdRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadReadings = useCallback(
    async (append = false, currentOffset = 0) => {
      const seq = ++reqIdRef.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const res = await host.storage.listReadings({
          mode: mode || undefined,
          category: category || undefined,
          outcome: outcome || undefined,
          followUp,
          sort,
          search: debouncedSearch.trim() || undefined,
          starred: starredOnly ? true : undefined,
          tag: tagFilter.trim() || undefined,
          from: dateFrom || undefined,
          to: dateTo || undefined,
          dueRemindOnly: dueRemindOnly ? true : undefined,
          limit: PAGE_SIZE,
          offset: currentOffset
        });
        if (seq !== reqIdRef.current) return;
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setTotal(res.total);
      } finally {
        if (seq === reqIdRef.current) {
          if (append) setLoadingMore(false);
          else setLoading(false);
        }
      }
    },
    [category, dateFrom, dateTo, debouncedSearch, dueRemindOnly, followUp, host.storage, mode, outcome, sort, starredOnly, tagFilter]
  );

  const loadDueReminders = useCallback(async () => {
    try {
      const res = await host.storage.listReadings({
        dueRemindOnly: true,
        limit: DUE_PREVIEW_LIMIT
      });
      setDueItems(res.items);
      setDueCount(res.total);
    } catch {
      // 提醒列表查询失败不阻断主卦录渲染
    }
  }, [host.storage]);

  useEffect(() => {
    void loadDueReminders();
  }, [loadDueReminders, refreshKey]);

  useEffect(() => {
    void loadReadings(false, 0);
  }, [loadReadings, refreshKey]);

  const loadAnalytics = useCallback(async () => {
    try {
      const res = await host.storage.getAnalytics();
      setAnalytics(res);
    } catch {
      // 统计刷新失败不阻断主卦录渲染
    }
  }, [host.storage]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics, refreshKey, total]);

  const handleOpen = async (chartId: string) => {
    const detail = await host.storage.getReadingDetail(chartId);
    if (!detail) {
      toast({ title: '未找到完整盘面数据', tone: 'warn' });
      return;
    }
    onOpenReading(detail.chart as unknown as ChartResult);
  };

  const activeFiltersCount =
    (mode ? 1 : 0) +
    (category ? 1 : 0) +
    (outcome ? 1 : 0) +
    (sort !== 'created_desc' || followUp !== 'all' ? 1 : 0);

  const hasAnyFilter = Boolean(
    mode ||
      category ||
      outcome ||
      followUp !== 'all' ||
      sort !== 'created_desc' ||
      search.trim() ||
      starredOnly ||
      dueRemindOnly ||
      tagFilter.trim() ||
      dateFrom ||
      dateTo
  );

  const resetFilters = () => {
    setMode('');
    setCategory('');
    setOutcome('');
    setFollowUp('all');
    setSort('created_desc');
  };

  const clearAllFilters = () => {
    resetFilters();
    setSearch('');
    setDebouncedSearch('');
    setStarredOnly(false);
    setDueRemindOnly(false);
    setTagFilter('');
    setDateFrom('');
    setDateTo('');
  };

  const openVerifyDialog = async (reading: ReadingRecord) => {
    const existing =
      reading.verification ??
      (await host.storage.getReadingDetail(reading.chartId))?.verification ??
      null;
    const isVerified = Boolean(existing && existing.outcome !== 'pending');
    setVerifyTarget(reading);
    setDraftOutcome(
      isVerified ? (existing!.outcome as Exclude<VerificationOutcome, 'pending'>) : null
    );
    setDraftScore(isVerified ? (existing!.accuracyScore ?? null) : null);
    setScoreTouched(Boolean(isVerified && existing!.accuracyScore !== null));
    setDraftTiming(existing?.timingMatch ?? 'na');
    setDraftTags(existing?.feedbackTags ? [...existing.feedbackTags] : []);
    setDraftActualEvent(existing?.actualEvent ?? '');
    setDraftNotes(existing?.userNotes ?? '');
  };

  const handleSelectOutcome = (next: Exclude<VerificationOutcome, 'pending'>) => {
    setDraftOutcome(next);
    if (!scoreTouched) {
      setDraftScore(next === 'accurate' ? 5 : next === 'partial' ? 3 : 1);
    }
  };

  const handleSelectScore = (score: number) => {
    setScoreTouched(true);
    setDraftScore((prev) => (prev === score ? null : score));
  };

  const toggleDraftTag = (tag: string) => {
    setDraftTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const handleSaveVerify = async () => {
    if (!verifyTarget || !draftOutcome) return;
    setSavingVerify(true);
    try {
      await host.storage.upsertVerification(verifyTarget.chartId, {
        outcome: draftOutcome,
        accuracyScore: draftScore,
        timingMatch: draftTiming,
        actualEvent: draftActualEvent,
        feedbackTags: draftTags,
        userNotes: draftNotes
      });
      toast({ title: `已保存验卦结论「${OUTCOME_META[draftOutcome].label}」`, tone: 'good' });
      setVerifyTarget(null);
      await Promise.all([loadReadings(false, 0), loadDueReminders(), loadAnalytics()]);
      onRemindersChanged?.();
    } finally {
      setSavingVerify(false);
    }
  };

  const handleResetVerifyPending = async () => {
    if (!verifyTarget) return;
    setSavingVerify(true);
    try {
      await host.storage.upsertVerification(verifyTarget.chartId, {
        outcome: 'pending',
        accuracyScore: null,
        timingMatch: 'na',
        actualEvent: draftActualEvent,
        feedbackTags: draftTags,
        userNotes: draftNotes
      });
      toast({ title: '已退回待验状态（原有备注已保留）', tone: 'neutral' });
      setVerifyTarget(null);
      await Promise.all([loadReadings(false, 0), loadDueReminders(), loadAnalytics()]);
      onRemindersChanged?.();
    } finally {
      setSavingVerify(false);
    }
  };

  const handleSnoozeReminder = async (chartId: string, days: number) => {
    const nextDate = addDaysToToday(days);
    try {
      await host.storage.updateReadingMeta(chartId, { remindAt: nextDate });
      toast({ title: `已顺延 ${days} 天至 ${nextDate}`, tone: 'good' });
      await Promise.all([loadReadings(false, 0), loadDueReminders()]);
      onRemindersChanged?.();
    } catch (err) {
      toast({
        title: '顺延提醒失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleClearReminder = async (chartId: string) => {
    try {
      await host.storage.updateReadingMeta(chartId, { remindAt: null });
      toast({ title: '已清除复盘提醒', tone: 'neutral' });
      await Promise.all([loadReadings(false, 0), loadDueReminders()]);
      onRemindersChanged?.();
    } catch (err) {
      toast({
        title: '清除提醒失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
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
    const filename = `${chartId}.html`;
    const mimeType = 'text/html;charset=utf-8';
    const handled = host.exportFile ? await host.exportFile(filename, html, mimeType) : false;
    if (!handled) {
      triggerBrowserDownload(filename, html, mimeType);
    }
    toast({ title: `已导出卷宗 ${filename}`, tone: 'good' });
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const chartId = deleteTarget.chartId;
    setDeleteTarget(null);
    await host.storage.deleteReading(chartId);
    toast({ title: `已归档删除 ${chartId}`, tone: 'neutral' });
    await Promise.all([loadReadings(false, 0), loadDueReminders(), loadAnalytics()]);
    onRemindersChanged?.();
  };

  const todayIso = formatLocalIsoDate(new Date());
  const parsedBatchTags = parseBatchTags(batchTagDraft);

  const handleBatchApplyTags = async () => {
    const targets = [...selectedIds];
    if (targets.length === 0 || parsedBatchTags.length === 0) return;
    setBatchBusy(true);
    try {
      for (const chartId of targets) {
        const cached = items.find((item) => item.chartId === chartId);
        const existingTags =
          cached?.tags ?? (await host.storage.getReadingDetail(chartId))?.reading.tags ?? [];
        const merged = Array.from(new Set([...existingTags, ...parsedBatchTags])).slice(0, 12);
        await host.storage.updateReadingMeta(chartId, { tags: merged });
      }
      setBatchTagOpen(false);
      setBatchTagDraft('');
      toast({ title: `已为 ${targets.length} 份卦录批量添加标签`, tone: 'good' });
      await loadReadings(false, 0);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchSetStarred = async (starred: boolean) => {
    const targets = [...selectedIds];
    if (targets.length === 0) return;
    setBatchBusy(true);
    try {
      for (const chartId of targets) {
        await host.storage.updateReadingMeta(chartId, { starred });
      }
      toast({
        title: starred
          ? `已为 ${targets.length} 份卦录设为星标`
          : `已取消 ${targets.length} 份卦录星标`,
        tone: 'good'
      });
      await loadReadings(false, 0);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchExportMarkdown = async () => {
    const targets = [...selectedIds];
    if (targets.length === 0) return;
    setBatchBusy(true);
    try {
      const reportBlocks: string[] = [];
      for (const chartId of targets) {
        const detail = await host.storage.getReadingDetail(chartId);
        if (!detail) continue;
        reportBlocks.push(
          buildMarkdownReport({
            chart: detail.chart as unknown as ChartResult,
            interpretations: detail.interpretations,
            verification: detail.verification
          })
        );
      }
      const exported = reportBlocks.length;
      if (exported === 0) {
        toast({ title: '未找到可导出的卦录详情', tone: 'warn' });
        return;
      }
      const blocks: string[] = [
        '# 易道卷宗 · 卦录批量复盘合集',
        `- 导出日期：${todayIso}\n- 收录卦数：${exported}`,
        ...reportBlocks
      ];
      const markdown = blocks.join('\n\n---\n\n');
      const filename = `yijing-ledger-batch-${todayIso.replaceAll('-', '')}.md`;
      const mimeType = 'text/markdown;charset=utf-8';
      const handled = host.exportFile ? await host.exportFile(filename, markdown, mimeType) : false;
      if (!handled) {
        triggerBrowserDownload(filename, markdown, mimeType);
      }
      toast({ title: `已导出 ${exported} 份卦录 Markdown 合集`, tone: 'good' });
    } finally {
      setBatchBusy(false);
    }
  };

  return (
     <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 p-3 sm:gap-4 sm:p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl font-bold tracking-wide text-ink-primary">卦录卷宗</h1>
          <p className="mt-0.5 text-xs text-ink-muted">共收录 {total} 份历史卦盘，支持验卦回溯与离线便携档案</p>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={batchMode ? 'primary' : 'outline'}
            onClick={() => {
              setBatchMode((v) => !v);
              setSelectedIds([]);
            }}
          >
            <span>{batchMode ? '退出批量' : '批量管理'}</span>
          </Button>
          <Button size="sm" variant="outline" onClick={() => setExportDialogOpen(true)}>
            <FileDown className="h-3.5 w-3.5" />
            <span>导出 .yijing</span>
          </Button>
          <ArchiveTransferDialog
            host={host}
            exportOpen={exportDialogOpen}
            onExportOpenChange={setExportDialogOpen}
            chartIds={selectedIds.length > 0 ? selectedIds : undefined}
            onImported={() => {
              void Promise.all([loadReadings(false, 0), loadDueReminders(), loadAnalytics()]);
              onRemindersChanged?.();
            }}
            renderImportTrigger={(openImport) => (
              <Button size="sm" variant="outline" onClick={openImport}>
                <FileUp className="h-3.5 w-3.5" />
                <span>导入档案</span>
              </Button>
            )}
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

      {/* 可折叠到期待验提醒条（纯应用内非侵入，不申请系统通知权限） */}
      {dueItems.length > 0 && (
        <Card
          data-testid="due-reminders-card"
          className="border-accent-ochre-border bg-accent-ochre-soft"
        >
          <CardContent className="flex flex-col gap-2.5 p-3">
            <button
              type="button"
              data-testid="due-reminders-toggle"
              aria-expanded={dueExpanded}
              onClick={() => setDueExpanded((prev) => !prev)}
              className="flex w-full min-w-0 items-center justify-between gap-2 text-left cursor-pointer"
            >
              <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-accent-ochre">
                <BellRing className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">到期待验提醒</span>
                <Badge tone="warn" className="tabular-nums">
                  {dueCount}
                </Badge>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-ink-secondary">
                <span>{dueExpanded ? '收起' : '展开'}</span>
                {dueExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </span>
            </button>

            {dueExpanded && (
              <div data-testid="due-reminders-list" className="flex flex-col gap-2">
                {dueItems.map((item) => {
                  const dueMeta = describeDueStatus(item.remindAt, todayIso);
                  return (
                    <div
                      key={item.chartId}
                      data-due-reminder-id={item.chartId}
                      className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone="accent">{SCHOOL_SHORT_LABELS[item.mode]}</Badge>
                          <span className="font-serif font-semibold text-ink-primary">
                            {item.benName}
                          </span>
                          <Badge tone={dueMeta.tone} className="tabular-nums">
                            {dueMeta.label}
                          </Badge>
                          {item.remindAt && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-ink-muted">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              {item.remindAt.slice(0, 10)}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 min-w-0 truncate text-ink-secondary">
                          {item.question || '（无具体占问）'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 shrink-0">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void handleOpen(item.chartId)}
                        >
                          打开原盘
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => void openVerifyDialog(item)}
                        >
                          快捷验卦
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleSnoozeReminder(item.chartId, 3)}
                        >
                          顺延 3 天
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleSnoozeReminder(item.chartId, 7)}
                        >
                          顺延 7 天
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleClearReminder(item.chartId)}
                        >
                          清除提醒
                        </Button>
                      </div>
                    </div>
                  );
                })}
                {dueCount > dueItems.length && (
                  <p className="text-[11px] text-ink-muted">
                    另 <span className="font-mono tabular-nums">{dueCount - dueItems.length}</span> 项可通过下方「到期复盘」筛选查看全部
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {analytics && (
        <div
          data-testid="ledger-kpi-strip"
          className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
        >
          <Card>
            <CardContent className="p-3">
              <div className="text-[11px] text-ink-muted">总卦数</div>
              <div className="mt-0.5 font-mono tabular-nums text-lg font-bold text-ink-primary">
                {analytics.totalReadings}
              </div>
            </CardContent>
          </Card>
          <button
            type="button"
            onClick={() => setOutcome((prev) => (prev === 'pending' ? '' : 'pending'))}
            aria-pressed={outcome === 'pending'}
            className="rounded-[var(--radius-panel)] text-left cursor-pointer"
          >
            <Card className={outcome === 'pending' ? 'border-accent-ochre-border bg-accent-ochre-soft' : 'hover:border-border-strong'}>
              <CardContent className="p-3">
                <div className="text-[11px] text-ink-muted">待验数（点击筛选）</div>
                <div className="mt-0.5 font-mono tabular-nums text-lg font-bold text-accent-ochre">
                  {Math.max(0, analytics.totalReadings - analytics.verifiedCount)}
                </div>
              </CardContent>
            </Card>
          </button>
          <Card>
            <CardContent className="p-3">
              <div className="text-[11px] text-ink-muted">已验准确率</div>
              <div className="mt-0.5 font-mono tabular-nums text-lg font-bold text-accent-jade">
                {analytics.verifiedCount > 0 ? `${(analytics.accuracyRate * 100).toFixed(1)}%` : '—'}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3">
              <div className="text-[11px] text-ink-muted">主力流派</div>
              <div className="mt-0.5 truncate text-sm font-semibold text-ink-primary">
                {(() => {
                  const top = [...analytics.byMode].sort((a, b) => b.total - a.total)[0];
                  return top ? SCHOOL_SHORT_LABELS[top.mode] : '暂无记录';
                })()}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {analytics && analytics.totalReadings > 0 && (
        <Card data-testid="ledger-insights-panel">
          <CardContent className="flex flex-col gap-3 p-3">
            <button
              type="button"
              data-testid="ledger-insights-toggle"
              aria-expanded={insightsExpanded}
              onClick={() => setInsightsExpanded((prev) => !prev)}
              className="flex w-full min-w-0 items-center justify-between gap-2 text-left cursor-pointer"
            >
              <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-ink-primary">
                <BarChart3 className="h-4 w-4 shrink-0 text-accent-secondary" aria-hidden="true" />
                <span className="truncate">准确率洞察（按流派 / 按门类）</span>
                <Badge tone="info" className="tabular-nums">
                  已验 {analytics.verifiedCount}
                </Badge>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-ink-secondary">
                <span>{insightsExpanded ? '收起' : '展开'}</span>
                {insightsExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </span>
            </button>

            {insightsExpanded && (
              <div className="grid min-w-0 grid-cols-1 gap-4 border-t border-border-subtle pt-3 md:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  <div className="text-[11px] font-semibold text-ink-secondary">按流派（点击联动筛选）</div>
                  {analytics.byMode.filter((bucket) => bucket.total > 0).length === 0 ? (
                    <div className="text-xs text-ink-muted">暂无流派记录</div>
                  ) : (
                    analytics.byMode
                      .filter((bucket) => bucket.total > 0)
                      .map((bucket) => {
                        const pct = bucket.verified > 0 ? Math.round(bucket.accuracyRate * 100) : 0;
                        const active = mode === bucket.mode;
                        return (
                          <button
                            key={bucket.mode}
                            type="button"
                            data-insight-mode={bucket.mode}
                            aria-pressed={active}
                            onClick={() =>
                              setMode((prev) => (prev === bucket.mode ? '' : bucket.mode))
                            }
                            className={`flex flex-col gap-1.5 rounded-[var(--radius-control)] border p-2 text-left text-xs transition-colors cursor-pointer ${
                              active
                                ? 'border-accent-primary-border bg-accent-primary-soft'
                                : 'border-border-subtle bg-surface-elevated hover:border-border-strong'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="min-w-0 truncate font-medium text-ink-primary">
                                {SCHOOL_LABELS[bucket.mode]}
                              </span>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-secondary">
                                {bucket.total} 卦 · 已验 {bucket.verified} ·{' '}
                                <span className="font-semibold text-ink-primary">
                                  {bucket.verified > 0 ? `${(bucket.accuracyRate * 100).toFixed(1)}%` : '—'}
                                </span>
                              </span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-panel">
                              <div
                                className={`h-full rounded-full transition-all ${accuracyBarToneClass(
                                  bucket.accuracyRate,
                                  bucket.verified
                                )}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </button>
                        );
                      })
                  )}
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <div className="text-[11px] font-semibold text-ink-secondary">按门类（点击联动筛选）</div>
                  {analytics.byCategory.filter((bucket) => bucket.total > 0).length === 0 ? (
                    <div className="text-xs text-ink-muted">暂无门类记录</div>
                  ) : (
                    [...analytics.byCategory]
                      .filter((bucket) => bucket.total > 0)
                      .sort((a, b) => b.total - a.total)
                      .map((bucket) => {
                        const pct = bucket.verified > 0 ? Math.round(bucket.accuracyRate * 100) : 0;
                        const active = category === bucket.categoryId;
                        return (
                          <button
                            key={bucket.categoryId}
                            type="button"
                            data-insight-category={bucket.categoryId}
                            aria-pressed={active}
                            onClick={() =>
                              setCategory((prev) =>
                                prev === bucket.categoryId ? '' : bucket.categoryId
                              )
                            }
                            className={`flex flex-col gap-1.5 rounded-[var(--radius-control)] border p-2 text-left text-xs transition-colors cursor-pointer ${
                              active
                                ? 'border-accent-primary-border bg-accent-primary-soft'
                                : 'border-border-subtle bg-surface-elevated hover:border-border-strong'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="min-w-0 truncate font-medium text-ink-primary">
                                {bucket.categoryName}
                              </span>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-secondary">
                                {bucket.total} 卦 · 已验 {bucket.verified} ·{' '}
                                <span className="font-semibold text-ink-primary">
                                  {bucket.verified > 0 ? `${(bucket.accuracyRate * 100).toFixed(1)}%` : '—'}
                                </span>
                              </span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-panel">
                              <div
                                className={`h-full rounded-full transition-all ${accuracyBarToneClass(
                                  bucket.accuracyRate,
                                  bucket.verified
                                )}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </button>
                        );
                      })
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* 多维筛选工具栏：搜索始终展示，其余筛选在手机端折叠到可展开面板 */}
      <Card>
        <CardContent className="flex flex-col gap-2.5 p-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-ink-muted" />
              <Input
                aria-label="搜索卦录"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索占问、卦名或原盘编号…"
                className="min-w-0 pl-8"
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="ledger-filter-toggle"
              aria-expanded={filtersOpen}
              aria-controls="ledger-filter-panel"
              onClick={() => setFiltersOpen((prev) => !prev)}
              className="shrink-0 md:hidden"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>筛选</span>
              {activeFiltersCount > 0 && (
                <span
                  data-testid="ledger-filter-count"
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-primary-soft px-1 font-mono text-[10px] text-accent-primary"
                >
                  {activeFiltersCount}
                </span>
              )}
            </Button>
          </div>

          <div
            id="ledger-filter-panel"
            data-testid="ledger-filter-panel"
            data-state={filtersOpen ? 'open' : 'closed'}
            className={`${filtersOpen ? 'grid' : 'hidden'} min-w-0 gap-2.5 md:grid md:grid-cols-4`}
          >
            <Select
              value={mode || '__all__'}
              onValueChange={(v) => setMode(v === '__all__' ? '' : (v as DivinationMode))}
            >
              <SelectTrigger aria-label="按流派筛选" className="h-9 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部流派</SelectItem>
                <SelectItem value="liuyao">六爻</SelectItem>
                <SelectItem value="meihua">梅花</SelectItem>
                <SelectItem value="zhouyi">周易</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={category || '__all__'}
              onValueChange={(v) => setCategory(v === '__all__' ? '' : (v as CategoryId))}
            >
              <SelectTrigger aria-label="按门类筛选" className="h-9 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部门类</SelectItem>
                {META.categories.map((cat) => (
                  <SelectItem key={cat.id} value={cat.id}>
                    {cat.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={outcome || '__all__'}
              onValueChange={(v) => setOutcome(v === '__all__' ? '' : (v as VerificationOutcome))}
            >
              <SelectTrigger aria-label="按验卦结论筛选" className="h-9 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部验卦状态</SelectItem>
                <SelectItem value="pending">待验</SelectItem>
                <SelectItem value="accurate">准确应验</SelectItem>
                <SelectItem value="partial">部分应验</SelectItem>
                <SelectItem value="inaccurate">存在偏差</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={`${sort}|${followUp}`}
              onValueChange={(v) => {
                const [s, f] = v.split('|');
                setSort(s as ReadingSort);
                setFollowUp(f as ReadingFollowUpFilter);
              }}
            >
              <SelectTrigger aria-label="排序与追问筛选" className="h-9 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="created_desc|all">最新起卦 · 全部</SelectItem>
                <SelectItem value="created_asc|all">最早起卦 · 全部</SelectItem>
                <SelectItem value="verified_desc|all">最近验卦 · 全部</SelectItem>
                <SelectItem value="created_desc|needs_verification">待验复盘优先</SelectItem>
                <SelectItem value="created_desc|with_ai">已有 AI 解卦</SelectItem>
                <SelectItem value="created_desc|with_followup">已有同盘追问</SelectItem>
              </SelectContent>
            </Select>

            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 md:col-span-4">
              <span data-testid="ledger-filter-status" className="text-[11px] text-ink-muted">
                已启用筛选：{activeFiltersCount} 项
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={activeFiltersCount === 0}
                onClick={resetFilters}
              >
                重置筛选
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2 text-xs">
            <Button
              size="sm"
              variant={starredOnly ? 'primary' : 'outline'}
              aria-pressed={starredOnly}
              onClick={() => setStarredOnly((v) => !v)}
            >
              <Star className={`h-3.5 w-3.5 ${starredOnly ? 'fill-current' : ''}`} />
              <span>仅看收藏</span>
            </Button>
            <Button
              size="sm"
              variant={dueRemindOnly ? 'primary' : 'outline'}
              aria-pressed={dueRemindOnly}
              onClick={() => setDueRemindOnly((v) => !v)}
            >
              <span>到期复盘{dueCount > 0 ? ` (${dueCount})` : ''}</span>
            </Button>
            <Input
              aria-label="按标签筛选"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              placeholder="标签筛选…"
              className="h-8 w-32 text-xs"
            />
            <Input
              aria-label="起始日期"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-8 w-36 text-xs"
            />
            <Input
              aria-label="结束日期"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-8 w-36 text-xs"
            />
            {hasAnyFilter && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={clearAllFilters}
                className="ml-auto text-accent-primary hover:text-accent-primary-hover"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>清空筛选</span>
              </Button>
            )}
          </div>

          {batchMode && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-accent-secondary-border bg-accent-secondary-soft px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setSelectedIds((prev) =>
                      prev.length === items.length ? [] : items.map((r) => r.chartId)
                    )
                  }
                >
                  {selectedIds.length === items.length && items.length > 0 ? '取消全选' : '全选当前页'}
                </Button>
                <span className="font-mono tabular-nums text-ink-secondary">
                  已选 {selectedIds.length} 项
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => {
                    setBatchTagDraft('');
                    setBatchTagOpen(true);
                  }}
                >
                  <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>批量打标</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => void handleBatchSetStarred(true)}
                >
                  <Star className="h-3.5 w-3.5 fill-accent-ochre text-accent-ochre" aria-hidden="true" />
                  <span>批量星标</span>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => void handleBatchSetStarred(false)}
                >
                  <span>取消星标</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => void handleBatchExportMarkdown()}
                >
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>批量导出 MD</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => setExportDialogOpen(true)}
                >
                  批量导出选中 .yijing
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={selectedIds.length === 0 || batchBusy}
                  onClick={() => setBatchDeleteOpen(true)}
                >
                  批量删除
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {loading ? (
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2" aria-label="正在加载卦录卷宗">
          {[1, 2, 3, 4].map((idx) => (
            <Card key={idx}>
              <CardContent className="flex flex-col gap-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex gap-1.5">
                    <Skeleton className="h-5 w-12" />
                    <Skeleton className="h-5 w-14" />
                    <Skeleton className="h-5 w-12" />
                  </div>
                  <Skeleton className="h-4 w-24" />
                </div>
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-4 w-full" />
                <div className="flex justify-between border-t border-border-subtle pt-2.5">
                  <Skeleton className="h-7 w-24" />
                  <Skeleton className="h-7 w-16" />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-14 text-center">
            <Search className="h-7 w-7 text-ink-muted/60" />
            <div className="font-serif text-base font-semibold text-ink-primary">暂无符合条件的卦录</div>
            <p className="text-xs text-ink-muted">可尝试清空筛选关键词，或前往「起卦」新增一卦存档</p>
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
            const isSelected = selectedIds.includes(item.chartId);
            const now = new Date();
            const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            const isDueReminder =
              Boolean(item.remindAt) && item.remindAt! <= today && verOutcome === 'pending';
            return (
              <Card key={item.chartId} className="flex flex-col justify-between">
                <CardContent className="flex flex-col gap-2.5 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {batchMode && (
                        <input
                          type="checkbox"
                          aria-label={`选择 ${item.chartId}`}
                          checked={isSelected}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              prev.includes(item.chartId)
                                ? prev.filter((id) => id !== item.chartId)
                                : [...prev, item.chartId]
                            )
                          }
                          className="h-4 w-4 cursor-pointer accent-accent-primary"
                        />
                      )}
                      <Badge tone="accent">{SCHOOL_SHORT_LABELS[item.mode]}</Badge>
                      <Badge tone="neutral">{item.categoryName}</Badge>
                      <Badge tone={outcomeMeta.tone}>{outcomeMeta.label}</Badge>
                      {item.hasAiInterpretation && <Badge tone="info">AI 解读</Badge>}
                      {isDueReminder && <Badge tone="warn">到期复盘</Badge>}
                      {(item.tags ?? []).map((tag) => (
                        <Badge key={tag} tone="outline">
                          #{tag}
                        </Badge>
                      ))}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={item.starred ? `取消收藏 ${item.chartId}` : `收藏 ${item.chartId}`}
                        aria-pressed={Boolean(item.starred)}
                        onClick={async () => {
                          await host.storage.updateReadingMeta(item.chartId, {
                            starred: !item.starred
                          });
                          await loadReadings(false, 0);
                        }}
                        className="rounded p-1 text-ink-muted hover:text-accent-ochre cursor-pointer"
                      >
                        <Star
                          className={`h-3.5 w-3.5 ${item.starred ? 'fill-accent-ochre text-accent-ochre' : ''}`}
                        />
                      </button>
                      <span className="font-mono text-[11px] text-ink-muted">
                        {item.createdAt.slice(0, 16).replace('T', ' ')}
                      </span>
                    </div>
                  </div>

                  <div>
                    <h3 className="font-serif text-base font-bold text-ink-primary">
                      {item.benName}
                      {item.bianName ? ` 之 ${item.bianName}` : '（六静卦）'}
                    </h3>
                    <p className="mt-0.5 min-w-0 break-words text-xs text-ink-secondary">
                      {item.question || '（无具体占问）'} · {METHOD_LABELS[item.method]} ·{' '}
                      <span className="font-mono">{item.chartId}</span>
                    </p>
                  </div>

                  {item.ruleSummary && (
                    <p className="line-clamp-2 text-xs leading-relaxed text-ink-muted">
                      {item.ruleSummary}
                    </p>
                  )}

                  <div className="mt-1 flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <Button size="sm" variant="primary" onClick={() => void handleOpen(item.chartId)}>
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>打开工作台</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void openVerifyDialog(item)}
                      >
                        <CheckCircle className="h-3.5 w-3.5" />
                        <span>{verOutcome === 'pending' ? '快捷标验' : '修改验卦'}</span>
                      </Button>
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
                        onClick={() => setDeleteTarget(item)}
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

      {items.length < total && (
        <div className="flex justify-center pt-2">
          <Button
            variant="outline"
            disabled={loadingMore}
            onClick={() => void loadReadings(true, items.length)}
          >
            {loadingMore ? '正在加载…' : `加载更多（已显示 ${items.length} / ${total} 条）`}
          </Button>
        </div>
      )}

      {/* 轻量验卦弹窗（防误点默认不预选结论，可选评分/应期/标签/备注） */}
      <Dialog
        open={verifyTarget !== null}
        onOpenChange={(open) => !open && setVerifyTarget(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {verifyTarget?.verification && verifyTarget.verification.outcome !== 'pending'
                ? '修改验卦结论'
                : '快捷标验'}
            </DialogTitle>
            <DialogDescription>
              {verifyTarget
                ? `《${verifyTarget.benName}》（${verifyTarget.chartId}）${
                    verifyTarget.question ? ` · ${verifyTarget.question}` : ''
                  }`
                : ''}
            </DialogDescription>
          </DialogHeader>

          {verifyTarget && (
            <div className="flex flex-col gap-3.5 text-xs">
              <div className="flex flex-col gap-1.5">
                <span className="font-medium text-ink-secondary">
                  应验结论 <span className="text-accent-primary">*</span>
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {(['accurate', 'partial', 'inaccurate'] as const).map((key) => {
                    const selected = draftOutcome === key;
                    return (
                      <Button
                        key={key}
                        size="sm"
                        variant={selected ? 'primary' : 'outline'}
                        aria-pressed={selected}
                        onClick={() => handleSelectOutcome(key)}
                      >
                        {OUTCOME_META[key].label}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-ink-secondary">准确度评分（可选）</span>
                    <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                      {draftScore !== null ? `${draftScore} 分` : '未评分'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Button
                        key={n}
                        size="sm"
                        variant={draftScore === n ? 'primary' : 'outline'}
                        aria-label={`评分 ${n} 分`}
                        aria-pressed={draftScore === n}
                        className="min-w-10 flex-1 px-0 font-mono tabular-nums"
                        onClick={() => handleSelectScore(n)}
                      >
                        {n}
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor="ledger-verify-timing" className="font-medium text-ink-secondary">
                    应期吻合度（可选）
                  </label>
                  <Select
                    value={draftTiming}
                    onValueChange={(v) => setDraftTiming(v as TimingMatch)}
                  >
                    <SelectTrigger
                      id="ledger-verify-timing"
                      aria-label="应期吻合度"
                      className="h-8 text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(TIMING_MATCH_LABELS) as TimingMatch[]).map((k) => (
                        <SelectItem key={k} value={k}>
                          {TIMING_MATCH_LABELS[k]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="font-medium text-ink-secondary">
                  {SCHOOL_LABELS[verifyTarget.mode]}复盘标签（可选）
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(META.feedbackTagsByMode[verifyTarget.mode] ?? []).map((tag) => {
                    const active = draftTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        title={META.feedbackTagGuide[tag]}
                        onClick={() => toggleDraftTag(tag)}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
                          active
                            ? 'border-accent-primary-border bg-accent-primary-solid text-accent-primary-fg'
                            : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:border-border-strong'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="ledger-verify-actual" className="font-medium text-ink-secondary">
                  实际应验简记（可选）
                </label>
                <Textarea
                  id="ledger-verify-actual"
                  rows={2}
                  value={draftActualEvent}
                  onChange={(e) => setDraftActualEvent(e.target.value)}
                  placeholder="简要记录实际发生情况，便于后续策略复盘"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="ledger-verify-notes" className="font-medium text-ink-secondary">
                  个人复盘备注（可选）
                </label>
                <Input
                  id="ledger-verify-notes"
                  value={draftNotes}
                  onChange={(e) => setDraftNotes(e.target.value)}
                  placeholder="一句话补充关键心得或偏差原因"
                />
              </div>
            </div>
          )}

          <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
            <div>
              {verifyTarget?.verification && verifyTarget.verification.outcome !== 'pending' && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={savingVerify}
                  onClick={() => void handleResetVerifyPending()}
                >
                  退回待验
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => setVerifyTarget(null)}>
                取消
              </Button>
              <Button
                disabled={!draftOutcome || savingVerify}
                onClick={() => void handleSaveVerify()}
              >
                {savingVerify ? '保存中…' : '保存验卦'}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认删除该卦录？</DialogTitle>
            <DialogDescription>
              {deleteTarget
                ? `即将删除《${deleteTarget.benName}》（${deleteTarget.chartId}）${
                    deleteTarget.question ? ` · 占问：${deleteTarget.question}` : ''
                  }。删除后将在当前列表中归档移除。`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void handleConfirmDelete()}>
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={batchTagOpen} onOpenChange={setBatchTagOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>批量添加标签（已选 {selectedIds.length} 份）</DialogTitle>
            <DialogDescription>
              支持逗号或空格分隔多个标签，将自动合并去重并保留原有标签（单条最多 12 个）。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 text-xs">
            <label htmlFor="ledger-batch-tag-input" className="font-medium text-ink-secondary">
              新增标签
            </label>
            <Input
              id="ledger-batch-tag-input"
              value={batchTagDraft}
              onChange={(e) => setBatchTagDraft(e.target.value)}
              placeholder="如：事业重点，复盘精选"
            />
            {parsedBatchTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] text-ink-muted">待添加：</span>
                {parsedBatchTags.map((tag) => (
                  <Badge key={tag} tone="info">
                    #{tag}
                  </Badge>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBatchTagOpen(false)}>
              取消
            </Button>
            <Button
              disabled={parsedBatchTags.length === 0 || batchBusy}
              onClick={() => void handleBatchApplyTags()}
            >
              确认添加标签
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={batchDeleteOpen} onOpenChange={setBatchDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认批量删除 {selectedIds.length} 份卦录？</DialogTitle>
            <DialogDescription>
              删除后所选卦录将在当前列表中归档移除，并可通过同步墓碑传播至其他设备。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBatchDeleteOpen(false)}>
              取消
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                const targets = [...selectedIds];
                setBatchDeleteOpen(false);
                setSelectedIds([]);
                for (const chartId of targets) {
                  await host.storage.deleteReading(chartId);
                }
                toast({ title: `已批量删除 ${targets.length} 份卦录`, tone: 'neutral' });
                await Promise.all([loadReadings(false, 0), loadDueReminders(), loadAnalytics()]);
                onRemindersChanged?.();
              }}
            >
              确认批量删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
