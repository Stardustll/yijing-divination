import { exportChartHtml, getHexagramDetail, getMeta, type ChartResult } from '@yijing/core';
import type {
  AiConfigRecord,
  AiInterpretationRecord,
  AiSseEvent,
  AiStatus,
  ReadingRecord,
  TimingMatch,
  VerificationOutcome,
  VerificationRecord
} from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  HexagramSvgChart,
  Input,
  MarkdownProse,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
  WorkbenchLayout,
  useToast,
  type LinePosition,
  type TextRef
} from '@yijing/ui';
import {
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  FileText,
  History,
  Image as ImageIcon,
  Lock,
  Plus,
  RotateCcw,
  Send,
  Settings,
  Sparkles,
  Square,
  Star,
  Trash2,
  X
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AppHostAdapter } from '../host/types';
import { ChartExportDialog } from '../components/ChartExportDialog';
import { DualModelComparePanel } from '../components/DualModelComparePanel';
import { FileExportDialog } from '../components/FileExportDialog';
import {
  MAX_CUSTOM_CHIP_LENGTH,
  MAX_CUSTOM_CHIPS_PER_SCHOOL,
  addCustomFollowUpChip,
  clearCustomFollowUpChips,
  loadCustomFollowUpChips,
  removeCustomFollowUpChip,
  type CustomFollowUpChipsBySchool
} from '../lib/customFollowUpChips';
import { coreChartToSvgProps } from '../lib/chartMapper';
import { buildMarkdownReport } from '../lib/markdownReport';
import { triggerBrowserDownload } from '../lib/archive';
import {
  METHOD_LABELS,
  OUTCOME_META,
  SCHOOL_LABELS,
  SCHOOL_SHORT_LABELS,
  TIMING_MATCH_LABELS
} from '../lib/labels';

/** WorkbenchView 排盘解卦工作台属性。 */
export interface WorkbenchViewProps {
  host: AppHostAdapter;
  chart: ChartResult | null;
  onGoCast: () => void;
  onOpenReading?: (chart: ChartResult) => void;
  onVerificationSaved?: (record: VerificationRecord) => void;
  /** 跳转到设置页 AI 配置面板的回调（未配置 AI 渠道时展示引导入口）。 */
  onGoSettings?: () => void;
}

const META = getMeta();

/**
 * 易学排盘与 AI 解卦三栏工作台：
 * 左栏交互式 SVG 卦盘（严格三派隔离与世应/动变/伏神/三合/体用联动）；
 * 中栏《周易》本经卦爻辞、彖传、大象与引擎规则证据链（点击爻位自动滚至并高亮对应爻辞）；
 * 右栏 SSE 流式 AI 深度解卦与原盘 `chartId` 锁定多轮追问；内置 3 步新手友好验卦抽屉。
 *
 * @param props 宿主适配器、当前活跃盘面与跳转回调
 * @returns 响应式排盘工作台视图
 */
export function WorkbenchView({
  host,
  chart,
  onGoCast,
  onOpenReading,
  onVerificationSaved,
  onGoSettings
}: WorkbenchViewProps) {
  const { toast } = useToast();
  const [selectedLine, setSelectedLine] = useState<LinePosition | null>(null);
  const [activeTextRefId, setActiveTextRefId] = useState<string | null>(null);
  const [classicTab, setClassicTab] = useState<'ben' | 'bian' | 'hu'>('ben');

  const [interpretations, setInterpretations] = useState<AiInterpretationRecord[]>([]);
  const [verification, setVerification] = useState<VerificationRecord | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [followUpInput, setFollowUpInput] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const streamEpochRef = useRef(0);
  const lineRefs = useRef<Partial<Record<LinePosition, HTMLDivElement | null>>>({});
  // 流式增量按帧合并刷新，避免每个 token 都触发整视图重渲染
  const pendingTextRef = useRef('');
  const pendingReasoningRef = useRef('');
  const rafRef = useRef<number | null>(null);
  // 本轮已累积的完整推理文本（供 done 事件留档快照）
  const streamingReasoningRef = useRef('');
  // 当前在途请求种类（供 SSE error 事件构造重试上下文）
  const pendingRequestKindRef = useRef<{ kind: 'interpret' | 'followup'; question: string }>({
    kind: 'interpret',
    question: ''
  });

  const applyBufferedStream = () => {
    const text = pendingTextRef.current;
    const reasoning = pendingReasoningRef.current;
    pendingTextRef.current = '';
    pendingReasoningRef.current = '';
    if (reasoning) {
      streamingReasoningRef.current += reasoning;
      setStreamingReasoning((prev) => prev + reasoning);
    }
    if (text) setStreamingText((prev) => prev + text);
  };

  const flushStreamBuffer = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    applyBufferedStream();
  };

  const cancelStreamBuffer = () => {
    pendingTextRef.current = '';
    pendingReasoningRef.current = '';
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const scheduleStreamFlush = () => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      applyBufferedStream();
    });
  };

  // 3 步验卦抽屉状态
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [fileExportDialogOpen, setFileExportDialogOpen] = useState(false);
  const [verifyStep, setVerifyStep] = useState<1 | 2 | 3>(1);
  const [outcome, setOutcome] = useState<VerificationOutcome>('accurate');
  const [accuracyScore, setAccuracyScore] = useState<number>(4);
  const [timingMatch, setTimingMatch] = useState<TimingMatch>('exact');
  const [feedbackTags, setFeedbackTags] = useState<string[]>([]);
  const [actualEvent, setActualEvent] = useState('');
  const [userNotes, setUserNotes] = useState('');
  const [savingVerify, setSavingVerify] = useState(false);
  const [starred, setStarred] = useState(false);
  const [readingTags, setReadingTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [remindAt, setRemindAt] = useState('');
  const [aiConfigs, setAiConfigs] = useState<AiConfigRecord[]>([]);
  const [selectedAiConfigId, setSelectedAiConfigId] = useState<string>('__default__');
  const [similarCases, setSimilarCases] = useState<ReadingRecord[]>([]);
  const [compareMode, setCompareMode] = useState(false);
  const [customChipsMap, setCustomChipsMap] = useState<CustomFollowUpChipsBySchool>(() =>
    loadCustomFollowUpChips()
  );
  const [chipDialogOpen, setChipDialogOpen] = useState(false);
  const [chipDraft, setChipDraft] = useState('');
  const [chipError, setChipError] = useState<string | null>(null);
  const customChipInputId = useId();
  // 流式失败待重试请求（保留上下文一键重试）与会话级深度推理留档（切盘清空）
  const [lastFailedRequest, setLastFailedRequest] = useState<
    { kind: 'interpret' | 'followup'; question: string; error: string } | null
  >(null);
  const [reasoningByTurn, setReasoningByTurn] = useState<ReadonlyMap<string, string>>(new Map());

  const activeChartId = chart?.chartId ?? null;
  const activeChartIdRef = useRef<string | null>(activeChartId);
  activeChartIdRef.current = activeChartId;

  useEffect(() => {
    streamEpochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    cancelStreamBuffer();
    setSelectedLine(null);
    setActiveTextRefId(null);
    setIsStreaming(false);
    setStreamingText('');
    setStreamingReasoning('');
    setFollowUpInput('');
    setClassicTab('ben');
    setLastFailedRequest(null);
    setReasoningByTurn(new Map());
    if (!activeChartId) {
      setInterpretations([]);
      setVerification(null);
      return;
    }
    const epoch = streamEpochRef.current;
    let cancelled = false;
    void host.storage.getReadingDetail(activeChartId).then((detail) => {
      if (cancelled || epoch !== streamEpochRef.current || activeChartIdRef.current !== activeChartId || !detail) return;
      setInterpretations(detail.interpretations);
      setVerification(detail.verification);
      setStarred(Boolean(detail.reading.starred));
      setReadingTags(detail.reading.tags ?? []);
      setRemindAt(detail.reading.remindAt ?? '');
      if (detail.verification) {
        setOutcome(detail.verification.outcome);
        setAccuracyScore(detail.verification.accuracyScore ?? 4);
        setTimingMatch(detail.verification.timingMatch);
        setFeedbackTags(detail.verification.feedbackTags);
        setActualEvent(detail.verification.actualEvent);
        setUserNotes(detail.verification.userNotes);
      } else {
        setOutcome('accurate');
        setAccuracyScore(4);
        setTimingMatch('exact');
        setFeedbackTags([]);
        setActualEvent('');
        setUserNotes('');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeChartId, host.storage]);

  useEffect(() => {
    let cancelled = false;
    void host.storage
      .listAiConfigs()
      .then((list) => {
        if (!cancelled) setAiConfigs(list);
      })
      .catch(() => {});
    void host.storage
      .getAiStatus()
      .then((status) => {
        if (!cancelled) setAiStatus(status);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [host.storage]);

  useEffect(() => {
    if (!chart) {
      setSimilarCases([]);
      return;
    }
    let cancelled = false;
    void host.storage
      .listReadings({ mode: chart.mode, limit: 20 })
      .then((res) => {
        if (cancelled) return;
        setSimilarCases(
          res.items
            .filter(
              (r) =>
                r.chartId !== chart.chartId &&
                r.verification &&
                r.verification.outcome !== 'pending' &&
                (r.benName === chart.hexagrams.ben.fullName || r.categoryId === chart.category.id)
            )
            .slice(0, 5)
        );
      })
      .catch(() => {
        if (!cancelled) setSimilarCases([]);
      });
    return () => {
      cancelled = true;
    };
  }, [chart, host.storage]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      cancelStreamBuffer();
    };
  }, []);

  const svgProps = useMemo(() => (chart ? coreChartToSvgProps(chart) : null), [chart]);
  const handleLineSelect = useCallback((pos: LinePosition) => {
    setSelectedLine(pos);
    setActiveTextRefId(`yaoci-${pos}`);
    const el = lineRefs.current[pos];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, []);
  const handleTextRefSelect = useCallback(
    (ref: TextRef) => {
      setActiveTextRefId(ref.id);
      if (ref.position) handleLineSelect(ref.position);
    },
    [handleLineSelect]
  );
  const activeClassicHex = useMemo(() => {
    if (!chart) return null;
    if (classicTab === 'bian' && chart.hexagrams.bian) {
      return getHexagramDetail(chart.hexagrams.bian.number) ?? null;
    }
    if (classicTab === 'hu' && chart.hexagrams.hu) {
      return getHexagramDetail(chart.hexagrams.hu.number) ?? null;
    }
    return null;
  }, [chart, classicTab]);

  const latestAiSummary = useMemo(() => {
    for (let i = interpretations.length - 1; i >= 0; i -= 1) {
      const turn = interpretations[i];
      if (turn?.role === 'assistant' && turn.content.trim()) {
        return turn.content;
      }
    }
    return null;
  }, [interpretations]);

  if (!chart || !svgProps) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="rounded-[var(--radius-panel)] border border-border-subtle bg-surface-panel p-8 shadow-panel max-w-md">
          <h2 className="font-serif text-lg font-bold text-ink-primary">当前尚未载入卦盘</h2>
          <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
            请先前往「起卦」新建一卦，或从「卦录」选择既有原盘载入工作台研读与解卦。
          </p>
          <Button className="mt-4" onClick={onGoCast}>
            <Sparkles className="h-4 w-4" />
            <span>立即起卦</span>
          </Button>
        </div>
      </div>
    );
  }

  const diagnosis =
    chart.mode === 'liuyao'
      ? chart.liuyao!.diagnosis
      : chart.mode === 'meihua'
        ? chart.meihua!.diagnosis
        : chart.zhouyi!.diagnosis;

  const handleSseEvent = (event: AiSseEvent, epoch: number, targetChartId: string) => {
    if (epoch !== streamEpochRef.current || activeChartIdRef.current !== targetChartId) return;
    if ('chartId' in event && event.chartId && event.chartId !== targetChartId) return;
    if (event.type === 'reasoning') {
      pendingReasoningRef.current += event.text;
      scheduleStreamFlush();
    } else if (event.type === 'delta') {
      pendingTextRef.current += event.text;
      scheduleStreamFlush();
    } else if (event.type === 'done') {
      flushStreamBuffer();
      setIsStreaming(false);
      setStreamingText('');
      setStreamingReasoning('');
      const record = event.interpretationRecord ?? null;
      if (record) {
        // 本轮非空深度推理随 done 留档至会话态，确保推理过程不再在流结束瞬间消失。
        const finalReasoning = streamingReasoningRef.current;
        if (finalReasoning.trim()) {
          const turnKey = record.clientUid ?? String(record.id);
          setReasoningByTurn((prev) => {
            const next = new Map(prev);
            next.set(turnKey, finalReasoning);
            return next;
          });
        }
        setInterpretations((prev) => {
          const idx = prev.findIndex(
            (turn) =>
              turn.id === record.id ||
              (record.clientUid !== null && turn.clientUid === record.clientUid)
          );
          if (idx === -1) return [...prev, record];
          const next = [...prev];
          next[idx] = record;
          return next;
        });
      }
      void host.storage.getReadingDetail(targetChartId).then((detail) => {
        if (epoch !== streamEpochRef.current || activeChartIdRef.current !== targetChartId) return;
        if (!detail) return;
        setInterpretations(() => {
          const base = detail.interpretations;
          if (!record) return base;
          const hasRecord = base.some(
            (turn) =>
              turn.id === record.id ||
              (record.clientUid !== null && turn.clientUid === record.clientUid)
          );
          return hasRecord ? base : [...base, record];
        });
      });
    } else if (event.type === 'error') {
      flushStreamBuffer();
      setIsStreaming(false);
      setLastFailedRequest({
        kind: pendingRequestKindRef.current.kind,
        question: pendingRequestKindRef.current.question,
        error: event.error
      });
      toast({ title: 'AI 解卦中断', description: event.error, tone: 'danger' });
    }
  };

  const startInterpret = async () => {
    if (isStreaming) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const epoch = ++streamEpochRef.current;
    const targetChartId = chart.chartId;
    cancelStreamBuffer();
    setIsStreaming(true);
    setStreamingText('');
    setStreamingReasoning('');
    streamingReasoningRef.current = '';
    setLastFailedRequest(null);
    pendingRequestKindRef.current = { kind: 'interpret', question: '' };
    try {
      const explicitConfigId =
        selectedAiConfigId !== '__default__' ? Number(selectedAiConfigId) : undefined;
      await host.apiClient.streamInterpret(
        {
          chartId: targetChartId,
          chart: chart as unknown as Record<string, unknown>,
          ...(explicitConfigId && Number.isFinite(explicitConfigId)
            ? { aiConfigId: explicitConfigId }
            : {}),
          stream: true
        },
        (event) => handleSseEvent(event, epoch, targetChartId),
        controller.signal
      );
    } catch (err) {
      if (epoch !== streamEpochRef.current || activeChartIdRef.current !== targetChartId) return;
      if ((err as Error)?.name !== 'AbortError') {
        setLastFailedRequest({
          kind: 'interpret',
          question: '',
          error: err instanceof Error ? err.message : String(err)
        });
        toast({
          title: '解卦请求失败',
          description: err instanceof Error ? err.message : String(err),
          tone: 'danger'
        });
      }
      setIsStreaming(false);
    }
  };

  const startFollowUp = async (question?: string) => {
    const q = (question ?? followUpInput).trim();
    if (!q || isStreaming) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const epoch = ++streamEpochRef.current;
    const targetChartId = chart.chartId;
    if (question === undefined) setFollowUpInput('');
    cancelStreamBuffer();
    setIsStreaming(true);
    setStreamingText('');
    setStreamingReasoning('');
    streamingReasoningRef.current = '';
    setLastFailedRequest(null);
    pendingRequestKindRef.current = { kind: 'followup', question: q };
    try {
      const explicitConfigId =
        selectedAiConfigId !== '__default__' ? Number(selectedAiConfigId) : undefined;
      await host.apiClient.streamFollowUp(
        {
          chartId: targetChartId,
          question: q,
          ...(explicitConfigId && Number.isFinite(explicitConfigId)
            ? { aiConfigId: explicitConfigId }
            : {}),
          stream: true
        },
        (event) => handleSseEvent(event, epoch, targetChartId),
        controller.signal
      );
    } catch (err) {
      if (epoch !== streamEpochRef.current || activeChartIdRef.current !== targetChartId) return;
      if ((err as Error)?.name !== 'AbortError') {
        if (question === undefined) setFollowUpInput(q);
        setLastFailedRequest({
          kind: 'followup',
          question: q,
          error: err instanceof Error ? err.message : String(err)
        });
        toast({
          title: '同盘追问失败',
          description: err instanceof Error ? err.message : String(err),
          tone: 'danger'
        });
      }
      setIsStreaming(false);
    }
  };

  /** 按失败留档一键重试：保留原请求上下文（首轮解卦或原追问文本）。 */
  const handleRetryFailedRequest = () => {
    const failed = lastFailedRequest;
    if (!failed) return;
    setLastFailedRequest(null);
    if (failed.kind === 'followup') {
      void startFollowUp(failed.question);
    } else {
      void startInterpret();
    }
  };

  /** 单轮重新生成：向上回溯最近 user 追问（该 assistant 为追问答复则以原追问重新发起，否则重新深度解卦，不清空草稿）。 */
  const handleRegenerateTurn = (turnIndex: number) => {
    if (isStreaming) return;
    const prevUser = interpretations
      .slice(0, turnIndex)
      .reverse()
      .find((t) => t.role === 'user');
    if (prevUser && interpretations[turnIndex - 1]?.role === 'user') {
      void startFollowUp(prevUser.content);
    } else {
      void startInterpret();
    }
  };

  const handleStopStreaming = () => {
    streamEpochRef.current += 1;
    flushStreamBuffer();
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const handleExportHtml = async () => {
    const html = exportChartHtml(chart, {
      interpretations: interpretations.map((i) => ({
        role: i.role,
        content: i.content,
        providerName: i.providerName,
        model: i.model
      })),
      verification: verification
        ? {
            outcome: verification.outcome,
            accuracyScore: verification.accuracyScore ?? undefined,
            timingMatch: verification.timingMatch,
            feedbackTags: verification.feedbackTags,
            actualEvent: verification.actualEvent,
            userNotes: verification.userNotes
          }
        : null
    });
    const filename = `${chart.chartId}-${chart.hexagrams.ben.fullName}.html`;
    const mimeType = 'text/html;charset=utf-8';
    const handled = host.exportFile ? await host.exportFile(filename, html, mimeType) : false;
    if (!handled) {
      triggerBrowserDownload(filename, html, mimeType);
    }
    toast({ title: '古典卷宗 HTML 已导出', tone: 'good' });
  };

  const handleToggleStar = async () => {
    try {
      const next = !starred;
      const updated = await host.storage.updateReadingMeta(chart.chartId, { starred: next });
      setStarred(Boolean(updated.starred));
      onVerificationSaved?.(
        verification ?? {
          chartId: chart.chartId,
          outcome: 'pending',
          accuracyScore: null,
          timingMatch: 'na',
          actualEvent: '',
          feedbackTags: [],
          userNotes: '',
          createdAt: updated.createdAt,
          updatedAt: updated.updatedAt,
          deletedAt: null
        }
      );
      toast({ title: next ? '已收藏该卦录' : '已取消收藏', tone: 'good' });
    } catch (err) {
      toast({
        title: '更新收藏状态失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleSaveMeta = async (patch: { tags?: string[]; remindAt?: string | null }) => {
    try {
      const updated = await host.storage.updateReadingMeta(chart.chartId, patch);
      setReadingTags(updated.tags ?? []);
      setRemindAt(updated.remindAt ?? '');
      toast({ title: '已更新标签与复盘提醒', tone: 'good' });
    } catch (err) {
      toast({
        title: '更新元信息失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  /** 构建当前原盘的完整 Markdown 报告（排盘 + AI 解卦 + 验卦），三派术语隔离违规时抛错。 */
  const buildReport = () =>
    buildMarkdownReport({ chart, interpretations, verification, reasoningByTurn });

  const handleCopyReport = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(buildReport());
      toast({ title: '已复制完整 Markdown 报告', tone: 'good' });
    } catch (err) {
      toast({
        title: '复制报告失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleExportReportMd = async () => {
    try {
      const md = buildReport();
      const filename = `${chart.chartId}-report.md`;
      const mimeType = 'text/markdown;charset=utf-8';
      const handled = host.exportFile ? await host.exportFile(filename, md, mimeType) : false;
      if (!handled) {
        triggerBrowserDownload(filename, md, mimeType);
      }
      toast({ title: 'Markdown 报告已导出', tone: 'good' });
    } catch (err) {
      toast({
        title: '导出报告失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleCopyTextChart = async () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(chart.textChart);
      toast({ title: '已复制纯文本卦盘', tone: 'good' });
    }
  };

  const toggleFeedbackTag = (tag: string) => {
    setFeedbackTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const handleSaveVerification = async () => {
    setSavingVerify(true);
    try {
      const saved = await host.storage.upsertVerification(chart.chartId, {
        outcome,
        accuracyScore: outcome === 'pending' ? null : accuracyScore,
        timingMatch,
        feedbackTags,
        actualEvent: actualEvent.trim(),
        userNotes: userNotes.trim()
      });
      setVerification(saved);
      onVerificationSaved?.(saved);
      setVerifyOpen(false);
      toast({ title: '验卦复盘已保存', description: `原盘 ${chart.chartId}`, tone: 'good' });
    } catch (err) {
      toast({
        title: '保存验卦失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    } finally {
      setSavingVerify(false);
    }
  };

  const modeTags = META.feedbackTagsByMode[chart.mode] ?? [];

  const headerBar = (
    <div
      data-testid="workbench-header"
      className="flex min-w-0 items-center justify-between gap-2 px-2.5 py-1.5 sm:px-4 sm:py-2.5"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        <Badge tone="accent" className="shrink-0">
          <span className="sm:hidden">{SCHOOL_SHORT_LABELS[chart.mode]}</span>
          <span className="hidden sm:inline">{SCHOOL_LABELS[chart.mode]}</span>
        </Badge>
        <Badge tone="neutral" className="hidden shrink-0 sm:inline-flex">
          {METHOD_LABELS[chart.method]}
        </Badge>
        <span
          className="hidden shrink-0 font-mono text-xs text-ink-muted sm:inline"
          data-testid="workbench-chart-id"
        >
          {chart.chartId}
        </span>
        <span
          data-testid="workbench-question"
          className="min-w-0 flex-1 truncate text-sm font-medium text-ink-primary"
          title={chart.question || '（常规卦理示范）'}
        >
          {chart.question || '（常规卦理示范）'}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1 sm:gap-2">
        <Button
          size="sm"
          variant="outline"
          className="shrink-0 px-2 sm:px-3"
          onClick={() => {
            setVerifyStep(1);
            setVerifyOpen(true);
          }}
        >
          <ClipboardCheck className="h-3.5 w-3.5" />
          <span>{verification ? `已验：${OUTCOME_META[verification.outcome].label}` : '验卦复盘'}</span>
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label="复制盘面"
          title="复制盘面"
          className="h-9 w-9 shrink-0 sm:h-8 sm:w-auto sm:gap-1.5 sm:px-3"
          onClick={handleCopyTextChart}
        >
          <Copy className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">复制盘面</span>
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={starred ? '取消收藏' : '收藏该卦'}
          aria-pressed={starred}
          title={starred ? '取消收藏' : '收藏该卦'}
          className="h-9 w-9 shrink-0 sm:h-8 sm:w-8"
          onClick={() => void handleToggleStar()}
        >
          <Star className={`h-3.5 w-3.5 ${starred ? 'fill-accent-ochre text-accent-ochre' : ''}`} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label="导出图片"
          title="导出高清排盘分享图"
          className="h-9 w-9 shrink-0 sm:h-8 sm:w-auto sm:gap-1.5 sm:px-3"
          onClick={() => setExportDialogOpen(true)}
        >
          <ImageIcon className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">导出图片</span>
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label="复制报告"
          title="复制「排盘 + AI 解卦」完整 Markdown 报告"
          className="h-9 w-9 shrink-0 sm:h-8 sm:w-auto sm:gap-1.5 sm:px-3"
          onClick={() => void handleCopyReport()}
        >
          <FileText className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">复制报告</span>
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label="导出文件"
          title="导出 Markdown 报告或古典卷宗 HTML"
          className="h-9 w-9 shrink-0 sm:h-8 sm:w-auto sm:gap-1.5 sm:px-3"
          onClick={() => setFileExportDialogOpen(true)}
        >
          <Download className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">导出文件</span>
        </Button>
      </div>
    </div>
  );

  const chartPane = (
    <div className="flex flex-col gap-3">
      {/* 历法与四柱信息条（严格流派隔离：梅花/周易不展示旬空月破） */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2 text-xs text-ink-secondary">
        <span className="font-serif font-semibold text-ink-primary whitespace-nowrap">
          {chart.calendar.pillars.year.ganzhi}年 {chart.calendar.pillars.month.ganzhi}月{' '}
          {chart.calendar.pillars.day.ganzhi}日 {chart.calendar.pillars.hour.ganzhi}时
        </span>
        <span className="whitespace-nowrap">节气：{chart.calendar.solarTerm.current}</span>
        <span className="whitespace-nowrap">农历：{chart.calendar.lunar.display}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {chart.mode === 'liuyao' ? (
            <>
              <Badge tone="warn">旬空：{chart.calendar.xunkong.join('')}</Badge>
              <Badge tone="danger">月破：{chart.calendar.yuepo}</Badge>
            </>
          ) : (
            <Badge tone="info">
              {chart.calendar.seasonalStrength.season}令 · {chart.calendar.seasonalStrength.旺}旺
            </Badge>
          )}
        </div>
      </div>

      <HexagramSvgChart
        {...svgProps}
        selectedLine={selectedLine}
        activeTextRefId={activeTextRefId}
        onLineSelect={handleLineSelect}
        onTextRefSelect={handleTextRefSelect}
      />

      {/* 引擎主线研判卡片 */}
      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-sm">确定性理法主线</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 py-3 text-xs">
          <p className="font-serif text-sm font-semibold text-accent-primary">{diagnosis.trend}</p>
          <p className="leading-relaxed text-ink-secondary">{diagnosis.summary}</p>
        </CardContent>
      </Card>
    </div>
  );

  const classicsHexView = activeClassicHex
    ? {
        number: activeClassicHex.number,
        fullName: activeClassicHex.fullName,
        guaci: activeClassicHex.guaci,
        tuanzhuan: activeClassicHex.tuanzhuan,
        daxiang: activeClassicHex.daxiang,
        guaciPlain: activeClassicHex.guaciPlain,
        lines: activeClassicHex.staticNajia.map((l) => ({
          position: l.position,
          label: l.label,
          yaoci: l.yaoci,
          xiaoxiang: l.xiaoxiang
        }))
      }
    : chart.hexagrams.ben;

  const baseFollowUpChips =
    chart.mode === 'liuyao'
      ? ['细推应期与关键月日', '深析用神旺衰与忌神制约', '给出具体趋避与行动建议']
      : chart.mode === 'meihua'
        ? ['深析体用生克与互卦演变', '结合卦象推演近期关键节点', '给出具体应对与决策建议']
        : ['结合卦辞爻辞解析当下处境', '推演事态后续转折趋势', '给出立身处事与行动建议'];
  const schoolCustomChips = customChipsMap[chart.mode] ?? [];
  const quickFollowUpChips = Array.from(new Set([...baseFollowUpChips, ...schoolCustomChips]));
  const canCompare = aiConfigs.length >= 2;

  const refreshInterpretations = async () => {
    const targetId = activeChartIdRef.current;
    if (!targetId) return;
    const detail = await host.storage.getReadingDetail(targetId);
    if (detail && activeChartIdRef.current === targetId) {
      setInterpretations(detail.interpretations);
    }
  };

  const handleAddCustomChip = () => {
    const res = addCustomFollowUpChip(customChipsMap, chart.mode, chipDraft);
    if (!res.ok) {
      setChipError(res.error);
      return;
    }
    setCustomChipsMap(res.next);
    setChipDraft('');
    setChipError(null);
    toast({ title: '已添加自定义快捷追问词', tone: 'good' });
  };

  const handleCopyMarkdown = (text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(
        () => toast({ title: '已复制解卦 Markdown 全文', tone: 'good' }),
        () => toast({ title: '复制失败，请手动选中文本复制', tone: 'warn' })
      );
    }
  };

  const classicsPane = (
    <div className="flex flex-col gap-4" data-testid="classics-pane">
      {(chart.hexagrams.bian || chart.hexagrams.hu) && (
        <Tabs
          value={classicTab}
          onValueChange={(v) => setClassicTab(v as 'ben' | 'bian' | 'hu')}
        >
          <TabsList className="w-full justify-start overflow-x-auto">
            <TabsTrigger value="ben" className="shrink-0 whitespace-nowrap">
              本卦 · {chart.hexagrams.ben.name}
            </TabsTrigger>
            {chart.hexagrams.bian && (
              <TabsTrigger value="bian" className="shrink-0 whitespace-nowrap">
                变卦 · {chart.hexagrams.bian.name}
              </TabsTrigger>
            )}
            {chart.hexagrams.hu && (
              <TabsTrigger value="hu" className="shrink-0 whitespace-nowrap">
                互卦 · {chart.hexagrams.hu.name}
              </TabsTrigger>
            )}
          </TabsList>
        </Tabs>
      )}

      {/* 卦辞 / 彖传 / 大象 */}
      <div className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-serif text-sm font-bold text-ink-primary">
            《{classicsHexView.fullName}》{classicTab === 'ben' ? '本经' : classicTab === 'bian' ? '变卦' : '互卦'}原典
          </h3>
          <Badge tone="neutral">第 {classicsHexView.number} 卦</Badge>
        </div>
        <dl className="mt-2.5 flex flex-col gap-2 text-xs leading-relaxed">
          <div>
            <dt className="font-semibold text-ink-muted">卦辞</dt>
            <dd className="mt-0.5 font-serif text-ink-primary">{classicsHexView.guaci}</dd>
          </div>
          <div>
            <dt className="font-semibold text-ink-muted">彖传</dt>
            <dd className="mt-0.5 font-serif text-ink-secondary">{classicsHexView.tuanzhuan}</dd>
          </div>
          <div>
            <dt className="font-semibold text-ink-muted">大象</dt>
            <dd className="mt-0.5 font-serif text-ink-secondary">{classicsHexView.daxiang}</dd>
          </div>
          <div>
            <dt className="font-semibold text-ink-muted">白话古注</dt>
            <dd className="mt-0.5 text-ink-secondary">{classicsHexView.guaciPlain}</dd>
          </div>
        </dl>
      </div>

      {/* 全部六爻爻辞（本卦支持点击卦盘爻位联动高亮） */}
      <div className="flex flex-col gap-2">
        <h4 className="font-serif text-xs font-semibold text-ink-muted">
          六爻爻辞与小象{classicTab === 'ben' ? '（点击卦盘联动）' : ''}
        </h4>
        {[...classicsHexView.lines].reverse().map((lineText) => {
          const pos = lineText.position as LinePosition;
          const isHighlighted = classicTab === 'ben' && selectedLine === pos;
          const zhouyiPos =
            chart.mode === 'zhouyi' && classicTab === 'bian'
              ? chart.zhouyi?.bianPositionAnalysis?.find((p) => p.position === pos)
              : undefined;
          return (
            <div
              key={`${classicTab}-${pos}`}
              ref={(node) => {
                if (classicTab === 'ben') lineRefs.current[pos] = node;
              }}
              data-yaoci-line={pos}
              data-highlighted={isHighlighted ? 'true' : 'false'}
              onClick={() => classicTab === 'ben' && handleLineSelect(pos)}
              className={`rounded-[var(--radius-control)] border p-2.5 text-xs transition-colors cursor-pointer ${
                isHighlighted
                  ? 'border-highlight-ring bg-highlight-bg'
                  : 'border-border-subtle bg-surface-panel hover:bg-surface-elevated'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-serif font-semibold text-ink-primary">{lineText.label}</span>
                <div className="flex flex-wrap items-center gap-1">
                  {zhouyiPos && (
                    <>
                      <Badge tone={zhouyiPos.dangwei ? 'good' : 'neutral'}>
                        {zhouyiPos.dangwei ? '当位' : '不当位'}
                      </Badge>
                      {zhouyiPos.dezhong && <Badge tone="info">得中</Badge>}
                      {zhouyiPos.zhengying && <Badge tone="accent">正应</Badge>}
                      {zhouyiPos.chengCheng && <Badge tone="outline">{zhouyiPos.chengCheng}</Badge>}
                    </>
                  )}
                  {isHighlighted && <Badge tone="info">当前联动</Badge>}
                </div>
              </div>
              <p className="mt-1 font-serif text-ink-primary">{lineText.yaoci}</p>
              <p className="mt-0.5 text-ink-muted">{lineText.xiaoxiang}</p>
            </div>
          );
        })}
      </div>

      {/* 规则证据链 */}
      <div className="flex flex-col gap-2">
        <h4 className="font-serif text-xs font-semibold text-ink-muted">
          引擎理法证据链（{diagnosis.evidenceChain.length} 条）
        </h4>
        {diagnosis.evidenceChain.map((ev, idx) => {
          const hitSelected = selectedLine !== null && ev.highlightLines.includes(selectedLine);
          return (
            <div
              key={idx}
              className={`rounded-[var(--radius-control)] border p-2.5 text-xs ${
                hitSelected
                  ? 'border-accent-primary-border bg-accent-primary-soft'
                  : 'border-border-subtle bg-surface-panel'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink-primary">{ev.title}</span>
                <Badge tone={ev.impact === 'positive' ? 'good' : ev.impact === 'negative' ? 'danger' : 'neutral'}>
                  {ev.source}
                </Badge>
              </div>
              <p className="mt-1 leading-relaxed text-ink-secondary">{ev.detail}</p>
            </div>
          );
        })}
      </div>

      {similarCases.length > 0 && (
        <details className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-2.5 text-xs">
          <summary className="flex cursor-pointer items-center gap-1.5 font-serif font-semibold text-ink-primary">
            <History className="h-3.5 w-3.5 text-accent-secondary" />
            <span>同派旧案参照（{similarCases.length}）</span>
          </summary>
          <div className="mt-2 flex flex-col gap-1.5">
            {similarCases.map((rec) => (
              <button
                key={rec.chartId}
                type="button"
                onClick={async () => {
                  if (!onOpenReading) return;
                  const full = await host.storage.getReadingDetail(rec.chartId);
                  if (full) onOpenReading(full.chart as unknown as ChartResult);
                }}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border-subtle bg-surface-elevated px-2.5 py-1.5 text-left transition-colors hover:border-border-strong cursor-pointer"
              >
                <span className="min-w-0 truncate text-ink-primary">
                  {rec.benName} · {rec.question || rec.chartId}
                </span>
                {rec.verification && (
                  <Badge tone={OUTCOME_META[rec.verification.outcome].tone}>
                    {OUTCOME_META[rec.verification.outcome].label}
                  </Badge>
                )}
              </button>
            ))}
          </div>
        </details>
      )}
    </div>
  );

  const selectedChannel =
    selectedAiConfigId === '__default__'
      ? (aiConfigs.find((c) => c.isActive) ?? null)
      : (aiConfigs.find((c) => String(c.id) === selectedAiConfigId) ?? null);
  const selectedAiChannelLabel =
    selectedAiConfigId === '__default__'
      ? '当前默认激活渠道'
      : selectedChannel
        ? `${selectedChannel.name}（${selectedChannel.model}）`
        : '当前默认激活渠道';
  const aiUnconfigured = aiStatus?.configured === false;

  const aiPane = (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid="ai-pane">
      {/* 原盘锁定指示栏：小屏单行保持高度，长编号省略并提供长按/标题提示 */}
      <div className="flex shrink-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-accent-secondary-border bg-accent-secondary-soft px-2.5 py-1.5 text-xs text-accent-secondary">
        <span
          className="inline-flex min-w-0 flex-1 items-center gap-1.5 font-medium"
          data-testid="locked-chart-banner"
          title={`一事不二占 · 原盘锁定 ${chart.chartId}`}
        >
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">一事不二占 · 原盘锁定 {chart.chartId}</span>
        </span>
        {isStreaming ? (
          <Button size="sm" variant="danger" className="shrink-0" onClick={handleStopStreaming}>
            <Square className="h-3 w-3" />
            <span>停止生成</span>
          </Button>
        ) : (
          <Button size="sm" className="shrink-0" onClick={startInterpret}>
            <Sparkles className="h-3.5 w-3.5" />
            <span>{interpretations.length > 0 ? '重新深度解卦' : '开始 AI 解卦'}</span>
          </Button>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        {canCompare && (
          <Button
            size="sm"
            variant={compareMode ? 'primary' : 'outline'}
            aria-pressed={compareMode}
            data-testid="ai-compare-toggle"
            onClick={() => {
              const next = !compareMode;
              if (next && isStreaming) handleStopStreaming();
              setCompareMode(next);
            }}
            className="h-8 shrink-0 text-xs"
          >
            <span>双模型对比</span>
          </Button>
        )}
        {aiConfigs.length > 0 && !compareMode && (
          <Select value={selectedAiConfigId} onValueChange={setSelectedAiConfigId}>
            <SelectTrigger
              aria-label="选择解卦 AI 渠道"
              title={selectedAiChannelLabel}
              className="h-8 w-full min-w-0 px-2.5 text-xs sm:w-56"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__default__">当前默认激活渠道</SelectItem>
              {aiConfigs.map((cfg) => (
                <SelectItem key={cfg.id} value={String(cfg.id)}>
                  {cfg.name}（{cfg.model}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {compareMode && canCompare && (
        <DualModelComparePanel
          key={chart.chartId}
          host={host}
          chart={chart}
          aiConfigs={aiConfigs}
          onCompleted={refreshInterpretations}
          onCopyText={handleCopyMarkdown}
        />
      )}

      {/* 对话与解卦流区域 */}
      <div
        data-testid="ai-messages"
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1"
      >
        {aiUnconfigured && (
          <div
            data-testid="ai-unconfigured-guide"
            role="status"
            className="rounded-[var(--radius-control)] border border-accent-ochre-border bg-accent-ochre-soft p-3 text-xs leading-relaxed text-accent-ochre"
          >
            <div className="font-medium">尚未配置 AI 解卦渠道</div>
            <div className="mt-1 text-ink-secondary">
              当前没有可用的大模型服务，无法进行 AI 解卦。请前往「设置 → AI 配置」添加并激活外部 AI 渠道，或选择管理员托管渠道。
            </div>
            {onGoSettings && (
              <Button size="sm" variant="secondary" className="mt-2" onClick={onGoSettings}>
                <Settings className="h-3.5 w-3.5" />
                <span>前往 AI 设置</span>
              </Button>
            )}
          </div>
        )}

        {lastFailedRequest && !isStreaming && (
          <div
            data-testid="ai-retry-banner"
            role="alert"
            className="flex shrink-0 items-start justify-between gap-2 rounded-[var(--radius-control)] border border-accent-primary-border bg-accent-primary-soft p-2.5 text-xs text-accent-primary"
          >
            <div className="min-w-0 flex-1 leading-relaxed">
              <div className="font-medium">
                {lastFailedRequest.kind === 'followup' ? '同盘追问失败' : 'AI 解卦失败'}，可保留上下文一键重试
              </div>
              <div className="mt-0.5 truncate text-ink-secondary" title={lastFailedRequest.error}>
                {lastFailedRequest.error}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button size="sm" variant="secondary" onClick={handleRetryFailedRequest}>
                <RotateCcw className="h-3.5 w-3.5" />
                <span>一键重试</span>
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label="关闭重试提示"
                className="h-8 w-8"
                onClick={() => setLastFailedRequest(null)}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}

        <p className="shrink-0 text-[11px] leading-relaxed text-ink-secondary opacity-80">
          深度推理过程仅保留在本次会话中（切盘清空）；解卦记录与卦盘已自动持久化。
        </p>

        {interpretations.length === 0 && !isStreaming && (
          <div className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-4 text-xs leading-relaxed text-ink-secondary">
            点击上方「开始 AI 解卦」启动流式解卦。所有推演严格基于当前确定性排盘证据与策略版本{' '}
            <span className="font-mono">v{chart.strategy.version}</span>，需先在设置中配置并激活外部大模型渠道。
          </div>
        )}

        {interpretations.map((turn, turnIndex) => (
          <article
            key={turn.id}
            data-turn-index={turnIndex}
            data-turn-role={turn.role}
            className={`min-w-0 break-words rounded-[var(--radius-control)] border p-2.5 text-xs leading-relaxed ${
              turn.role === 'user'
                ? 'ml-4 border-accent-secondary-border bg-accent-secondary-soft text-ink-primary sm:ml-6'
                : 'border-border-subtle bg-surface-panel text-ink-primary'
            }`}
          >
            <div className="mb-1 flex min-w-0 items-center justify-between gap-2 text-[10px] text-ink-muted">
              <span className="min-w-0 truncate font-semibold">
                {turn.role === 'user' ? `同盘追问（${turn.chartId}）` : `${turn.providerName} · ${turn.model}`}
              </span>
              <div className="flex items-center gap-1.5">
                {turn.role === 'assistant' && (
                  <>
                    <button
                      type="button"
                      aria-label="重新生成该轮解卦"
                      data-testid={`ai-regenerate-${turnIndex}`}
                      disabled={isStreaming}
                      onClick={() => handleRegenerateTurn(turnIndex)}
                      className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] text-ink-muted hover:bg-surface-elevated hover:text-ink-primary disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>重新生成</span>
                    </button>
                    <button
                      type="button"
                      aria-label="复制解卦内容"
                      onClick={() => handleCopyMarkdown(turn.content)}
                      className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] text-ink-muted hover:bg-surface-elevated hover:text-ink-primary cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      <span>复制</span>
                    </button>
                  </>
                )}
                <span className="shrink-0 font-mono">{turn.createdAt.slice(11, 19)}</span>
              </div>
            </div>
            {turn.role === 'assistant' &&
              (() => {
                const reasoning = reasoningByTurn.get(turn.clientUid ?? String(turn.id));
                return reasoning ? (
                  <details className="mb-2 rounded border border-border-subtle bg-surface-elevated p-2 text-[11px] text-ink-muted">
                    <summary className="cursor-pointer font-medium">深度推理过程</summary>
                    <div className="mt-1 whitespace-pre-wrap">{reasoning}</div>
                  </details>
                ) : null;
              })()}
            {turn.role === 'assistant' ? (
              <MarkdownProse content={turn.content} />
            ) : (
              <div className="whitespace-pre-wrap">{turn.content}</div>
            )}
          </article>
        ))}

        {isStreaming && (
          <article
            data-testid="ai-streaming-card"
            className="rounded-[var(--radius-control)] border border-accent-primary-border bg-surface-panel p-2.5 text-xs leading-relaxed"
          >
            {streamingReasoning && (
              <details className="mb-2 rounded border border-border-subtle bg-surface-elevated p-2 text-[11px] text-ink-muted">
                <summary className="cursor-pointer font-medium">深度推理过程</summary>
                <div className="mt-1 whitespace-pre-wrap">{streamingReasoning}</div>
              </details>
            )}
            {streamingText ? (
              <MarkdownProse content={streamingText} />
            ) : (
              <div className="text-ink-muted">正在结合原盘与典籍推演中…</div>
            )}
          </article>
        )}
      </div>

      {/* 流派专属快捷追问建议：小屏单行横滑，避免多行占用解卦阅读高度 */}
      <div
        data-testid="quick-followup-chips"
        className="flex shrink-0 flex-nowrap gap-1.5 overflow-x-auto overscroll-x-contain border-t border-border-subtle pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {quickFollowUpChips.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={isStreaming}
            onClick={() => setFollowUpInput(chip)}
            className="inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-border-subtle bg-surface-elevated px-2.5 py-1 text-[11px] text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary disabled:opacity-50 pointer-coarse:min-h-11 cursor-pointer"
          >
            {chip}
          </button>
        ))}
        <button
          type="button"
          data-testid="custom-chips-open"
          onClick={() => {
            setChipError(null);
            setChipDraft('');
            setChipDialogOpen(true);
          }}
          className="inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border border-dashed border-border-strong bg-surface-panel px-2.5 py-1 text-[11px] font-medium text-accent-secondary transition-colors hover:border-accent-secondary hover:bg-accent-secondary-soft pointer-coarse:min-h-11 cursor-pointer"
        >
          <Plus className="h-3 w-3" aria-hidden="true" />
          <span>自定义</span>
        </button>
      </div>

      {/* 锁定原盘多轮追问输入框 */}
      <form
        className="flex shrink-0 items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void startFollowUp();
        }}
      >
        <Input
          aria-label="同盘追问输入"
          className="min-w-0 flex-1"
          value={followUpInput}
          onChange={(e) => setFollowUpInput(e.target.value)}
          placeholder="围绕原盘深入追问（如：应期、风险与建议）…"
          disabled={isStreaming}
        />
        <Button type="submit" className="shrink-0" disabled={isStreaming || !followUpInput.trim()}>
          <Send className="h-3.5 w-3.5" />
          <span>追问</span>
        </Button>
      </form>
    </div>
  );

  return (
    <div className="h-full min-h-0 w-full">
      <WorkbenchLayout
        header={headerBar}
        chartPane={chartPane}
        classicsPane={classicsPane}
        aiPane={aiPane}
      />

      {/* 3 步新手友好验卦复盘抽屉 */}
      <Sheet open={verifyOpen} onOpenChange={setVerifyOpen}>
        <SheetContent responsive>
          <SheetHeader>
            <SheetTitle>验卦复盘（第 {verifyStep} / 3 步）</SheetTitle>
            <SheetDescription>
              记录事后真实应验情况，驱动个人策略统计进化与准确率画像
            </SheetDescription>
          </SheetHeader>

          <div className="flex flex-col gap-4 overflow-y-auto py-2">
            <div className="flex gap-1.5">
              {([1, 2, 3] as const).map((step) => (
                <button
                  key={step}
                  type="button"
                  onClick={() => setVerifyStep(step)}
                  className={`inline-flex flex-1 items-center justify-center rounded-[var(--radius-control)] border py-1.5 text-xs font-medium pointer-coarse:min-h-11 cursor-pointer ${
                    verifyStep === step
                      ? 'border-accent-primary-border bg-accent-primary-soft text-accent-primary'
                      : 'border-border-subtle bg-surface-elevated text-ink-muted'
                  }`}
                >
                  {step === 1 ? '1. 应验结论' : step === 2 ? '2. 应期与标签' : '3. 实况复盘'}
                </button>
              ))}
            </div>

            {verifyStep === 1 && (
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-2">
                  {(['accurate', 'partial', 'inaccurate', 'pending'] as VerificationOutcome[]).map((opt) => (
                    <Button
                      key={opt}
                      variant={outcome === opt ? 'primary' : 'outline'}
                      onClick={() => setOutcome(opt)}
                    >
                      {OUTCOME_META[opt].label}
                    </Button>
                  ))}
                </div>
                {outcome !== 'pending' && (
                  <div className="flex flex-col gap-2">
                    <span className="text-xs font-medium text-ink-secondary">
                      综合准确度评分：{accuracyScore} / 5
                    </span>
                    <div className="flex gap-2">
                      {[1, 2, 3, 4, 5].map((score) => (
                        <Button
                          key={score}
                          size="sm"
                          variant={accuracyScore === score ? 'primary' : 'outline'}
                          onClick={() => setAccuracyScore(score)}
                          className="flex-1"
                        >
                          {score} 星
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {verifyStep === 2 && (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="verify-timing" className="text-xs font-medium text-ink-secondary">
                    应期吻合度
                  </label>
                  <Select
                    value={timingMatch}
                    onValueChange={(v) => setTimingMatch(v as TimingMatch)}
                  >
                    <SelectTrigger id="verify-timing" aria-label="应期吻合度" className="h-9 text-xs">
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

                <div className="flex flex-col gap-2">
                  <span className="text-xs font-medium text-ink-secondary">
                    {SCHOOL_LABELS[chart.mode]}专属复盘标签（悬停查看白话释义）
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {modeTags.map((tag) => {
                      const active = feedbackTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          title={META.feedbackTagGuide[tag]}
                          onClick={() => toggleFeedbackTag(tag)}
                          className={`inline-flex items-center justify-center rounded-full border px-2.5 py-1 text-xs transition-colors pointer-coarse:min-h-11 cursor-pointer ${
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
              </div>
            )}

            {verifyStep === 3 && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="verify-actual" className="text-xs font-medium text-ink-secondary">
                    事后实际发生情况
                  </label>
                  <Textarea
                    id="verify-actual"
                    value={actualEvent}
                    onChange={(e) => setActualEvent(e.target.value)}
                    placeholder="简述事件实际发展、转折日期与最终结果"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="verify-notes" className="text-xs font-medium text-ink-secondary">
                    个人复盘心得
                  </label>
                  <Textarea
                    id="verify-notes"
                    value={userNotes}
                    onChange={(e) => setUserNotes(e.target.value)}
                    placeholder={
                      chart.mode === 'meihua'
                        ? '记录体用生克、互变趋势与应期信号哪些最值得日后留意'
                        : chart.mode === 'zhouyi'
                          ? '记录卦爻辞取舍与应期信号哪些最值得日后留意'
                          : '记录哪些爻位/用神/应期信号最值得日后留意'
                    }
                  />
                </div>
                <div className="flex flex-col gap-1.5 border-t border-border-subtle pt-3">
                  <label htmlFor="verify-remind-at" className="text-xs font-medium text-ink-secondary">
                    预期应期 / 复盘提醒日（可选）
                  </label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="verify-remind-at"
                      type="date"
                      value={remindAt}
                      onChange={(e) => setRemindAt(e.target.value)}
                      className="max-w-xs"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleSaveMeta({ remindAt: remindAt || null })}
                    >
                      保存提醒日
                    </Button>
                  </div>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="verify-custom-tag" className="text-xs font-medium text-ink-secondary">
                    自定义标签（最多 12 个）
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {readingTags.map((tag) => (
                      <Badge key={tag} tone="neutral">
                        <span>{tag}</span>
                        <button
                          type="button"
                          aria-label={`移除标签 ${tag}`}
                          onClick={() =>
                            void handleSaveMeta({ tags: readingTags.filter((t) => t !== tag) })
                          }
                          className="ml-1 cursor-pointer text-ink-muted hover:text-ink-primary"
                        >
                          ×
                        </button>
                      </Badge>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      id="verify-custom-tag"
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      placeholder="输入标签后点击添加"
                      className="max-w-xs"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!tagDraft.trim() || readingTags.length >= 12}
                      onClick={() => {
                        const nextTag = tagDraft.trim().slice(0, 32);
                        if (!nextTag || readingTags.includes(nextTag)) return;
                        setTagDraft('');
                        void handleSaveMeta({ tags: [...readingTags, nextTag] });
                      }}
                    >
                      添加标签
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <SheetFooter>
            {verifyStep > 1 && (
              <Button variant="outline" onClick={() => setVerifyStep((s) => (s - 1) as 1 | 2 | 3)}>
                上一步
              </Button>
            )}
            {verifyStep < 3 ? (
              <Button onClick={() => setVerifyStep((s) => (s + 1) as 1 | 2 | 3)}>下一步</Button>
            ) : (
              <Button disabled={savingVerify} onClick={handleSaveVerification}>
                <CheckCircle2 className="h-4 w-4" />
                <span>保存验卦记录</span>
              </Button>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ChartExportDialog
        open={exportDialogOpen}
        onOpenChange={setExportDialogOpen}
        chart={chart}
        verification={verification}
        latestAiSummary={latestAiSummary}
        host={host}
      />

      <FileExportDialog
        open={fileExportDialogOpen}
        onOpenChange={setFileExportDialogOpen}
        markdownFilename={`${chart.chartId}-report.md`}
        htmlFilename={`${chart.chartId}-${chart.hexagrams.ben.fullName}.html`}
        onExportMarkdown={handleExportReportMd}
        onExportHtml={handleExportHtml}
        onCopyMarkdown={handleCopyReport}
      />

      <Dialog open={chipDialogOpen} onOpenChange={setChipDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>管理自定义快捷追问词（{SCHOOL_SHORT_LABELS[chart.mode]}）</DialogTitle>
            <DialogDescription>
              按流派独立保存在本地，每派最多 {MAX_CUSTOM_CHIPS_PER_SCHOOL} 条、单条不超过{' '}
              {MAX_CUSTOM_CHIP_LENGTH} 字。
              {chart.mode !== 'liuyao' ? '梅花与周易模式严格拦截六爻专属术语。' : ''}
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex flex-col gap-2 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              handleAddCustomChip();
            }}
          >
            <label htmlFor={customChipInputId} className="font-medium text-ink-secondary">
              新增快捷追问词
            </label>
            <div className="flex items-center gap-2">
              <Input
                id={customChipInputId}
                value={chipDraft}
                onChange={(e) => {
                  setChipDraft(e.target.value);
                  if (chipError) setChipError(null);
                }}
                maxLength={MAX_CUSTOM_CHIP_LENGTH}
                placeholder="例如：帮我整理三个关键观察节点"
                className="min-w-0 flex-1"
              />
              <Button type="submit" size="sm" className="shrink-0">
                添加
              </Button>
            </div>
            {chipError && (
              <p
                role="alert"
                className="rounded border border-accent-primary-border bg-accent-primary-soft px-2 py-1 text-[11px] text-accent-primary"
              >
                {chipError}
              </p>
            )}
          </form>

          <div className="flex flex-col gap-1.5 text-xs">
            <div className="text-[11px] text-ink-muted">
              当前已保存（{schoolCustomChips.length} / {MAX_CUSTOM_CHIPS_PER_SCHOOL}）
            </div>
            {schoolCustomChips.length === 0 ? (
              <div className="rounded-[var(--radius-control)] border border-dashed border-border-subtle bg-surface-elevated p-3 text-center text-ink-muted">
                暂无自定义追问词
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {schoolCustomChips.map((chip) => (
                  <div
                    key={chip}
                    className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-2.5 py-1.5"
                  >
                    <span className="min-w-0 truncate text-ink-primary">{chip}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`删除追问词 ${chip}`}
                      className="h-7 w-7 shrink-0"
                      onClick={() =>
                        setCustomChipsMap((prev) =>
                          removeCustomFollowUpChip(prev, chart.mode, chip)
                        )
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
            <div>
              {schoolCustomChips.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setCustomChipsMap((prev) => clearCustomFollowUpChips(prev, chart.mode));
                    toast({ title: '已清空本派自定义追问词', tone: 'neutral' });
                  }}
                >
                  清空本派自定义
                </Button>
              )}
            </div>
            <Button variant="outline" onClick={() => setChipDialogOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
