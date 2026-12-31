import type { AiConfigRecord, AiSseEvent } from '@yijing/contracts';
import type { ChartResult } from '@yijing/core';
import {
  Badge,
  Button,
  MarkdownProse,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@yijing/ui';
import { Copy, RotateCcw, Sparkles, Square } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { AppHostAdapter } from '../host/types';

type CompareSlotId = 'A' | 'B';

interface CompareSlotState {
  status: 'idle' | 'streaming' | 'done' | 'error' | 'aborted';
  text: string;
  reasoning: string;
  error: string | null;
}

const EMPTY_SLOT: CompareSlotState = {
  status: 'idle',
  text: '',
  reasoning: '',
  error: null
};

const SLOT_STATUS_META: Record<
  CompareSlotState['status'],
  { label: string; tone: 'neutral' | 'info' | 'good' | 'warn' | 'danger' }
> = {
  idle: { label: '待运行', tone: 'neutral' },
  streaming: { label: '生成中', tone: 'info' },
  done: { label: '已完成', tone: 'good' },
  aborted: { label: '已中止', tone: 'warn' },
  error: { label: '失败', tone: 'danger' }
};

/** DualModelComparePanel 同盘双模型并排对比面板属性。 */
export interface DualModelComparePanelProps {
  host: AppHostAdapter;
  chart: ChartResult;
  aiConfigs: AiConfigRecord[];
  /** 对比或重试结束后通知外层工作台刷新已持久化的解读列表。 */
  onCompleted: () => Promise<void>;
  onCopyText: (text: string) => void;
}

/**
 * 同盘双模型并排流式对比面板：并行调用两路 `streamInterpret`（复用现有 `interpretations` 落库），
 * 各自维护独立 `AbortController`、共享 `epoch` 切盘中止防串台、独立可折叠深度推理与单路重试。
 *
 * @param props 宿主适配器、当前原盘、可用 AI 渠道与刷新/复制回调
 * @returns 响应式双栏对比视图
 */
export function DualModelComparePanel({
  host,
  chart,
  aiConfigs,
  onCompleted,
  onCopyText
}: DualModelComparePanelProps) {
  const selectAId = useId();
  const selectBId = useId();
  const [channelAId, setChannelAId] = useState<string>(() =>
    aiConfigs[0] ? String(aiConfigs[0].id) : ''
  );
  const [channelBId, setChannelBId] = useState<string>(() =>
    aiConfigs[1] ? String(aiConfigs[1].id) : ''
  );
  const [slotA, setSlotA] = useState<CompareSlotState>(EMPTY_SLOT);
  const [slotB, setSlotB] = useState<CompareSlotState>(EMPTY_SLOT);

  const epochRef = useRef(0);
  const abortARef = useRef<AbortController | null>(null);
  const abortBRef = useRef<AbortController | null>(null);
  const activeChartIdRef = useRef(chart.chartId);
  activeChartIdRef.current = chart.chartId;

  // 渠道列表变化时确保 A/B 均指向有效且互不相同的渠道
  useEffect(() => {
    const validIds = new Set(aiConfigs.map((cfg) => String(cfg.id)));
    let nextA = validIds.has(channelAId) ? channelAId : (aiConfigs[0] ? String(aiConfigs[0].id) : '');
    let nextB = validIds.has(channelBId) ? channelBId : '';
    if (!nextB || nextB === nextA) {
      const other = aiConfigs.find((cfg) => String(cfg.id) !== nextA);
      nextB = other ? String(other.id) : '';
    }
    if (!nextA && nextB) {
      nextA = nextB;
      nextB = '';
    }
    if (nextA !== channelAId) setChannelAId(nextA);
    if (nextB !== channelBId) setChannelBId(nextB);
  }, [aiConfigs, channelAId, channelBId]);

  // 切换卦盘或卸载组件时中止两路流并递增 epoch 丢弃迟到事件
  useEffect(() => {
    activeChartIdRef.current = chart.chartId;
    epochRef.current += 1;
    abortARef.current?.abort();
    abortBRef.current?.abort();
    abortARef.current = null;
    abortBRef.current = null;
    setSlotA(EMPTY_SLOT);
    setSlotB(EMPTY_SLOT);
    return () => {
      epochRef.current += 1;
      abortARef.current?.abort();
      abortBRef.current?.abort();
      abortARef.current = null;
      abortBRef.current = null;
    };
  }, [chart.chartId]);

  const setSlotState = (
    slot: CompareSlotId,
    updater: (prev: CompareSlotState) => CompareSlotState
  ) => {
    if (slot === 'A') setSlotA(updater);
    else setSlotB(updater);
  };

  const runSlot = async (
    slot: CompareSlotId,
    configId: number,
    epoch: number,
    targetChartId: string
  ) => {
    const controller = new AbortController();
    if (slot === 'A') {
      abortARef.current?.abort();
      abortARef.current = controller;
    } else {
      abortBRef.current?.abort();
      abortBRef.current = controller;
    }
    setSlotState(slot, () => ({
      status: 'streaming',
      text: '',
      reasoning: '',
      error: null
    }));

    const handleEvent = (event: AiSseEvent) => {
      if (epoch !== epochRef.current || activeChartIdRef.current !== targetChartId) return;
      if ('chartId' in event && event.chartId && event.chartId !== targetChartId) return;
      if (event.type === 'reasoning') {
        setSlotState(slot, (prev) => ({ ...prev, reasoning: prev.reasoning + event.text }));
      } else if (event.type === 'delta') {
        setSlotState(slot, (prev) => ({ ...prev, text: prev.text + event.text }));
      } else if (event.type === 'error') {
        setSlotState(slot, (prev) => ({ ...prev, status: 'error', error: event.error }));
      } else if (event.type === 'done') {
        setSlotState(slot, (prev) => ({ ...prev, status: 'done' }));
      }
    };

    try {
      await host.apiClient.streamInterpret(
        {
          chartId: targetChartId,
          chart: chart as unknown as Record<string, unknown>,
          aiConfigId: configId,
          stream: true
        },
        handleEvent,
        controller.signal
      );
      if (epoch === epochRef.current && activeChartIdRef.current === targetChartId) {
        setSlotState(slot, (prev) =>
          prev.status === 'streaming' ? { ...prev, status: 'done' } : prev
        );
      }
    } catch (err) {
      if (epoch !== epochRef.current || activeChartIdRef.current !== targetChartId) return;
      const isAbort =
        controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError');
      if (isAbort) {
        setSlotState(slot, (prev) => ({ ...prev, status: 'aborted' }));
      } else {
        setSlotState(slot, (prev) => ({
          ...prev,
          status: 'error',
          error: err instanceof Error ? err.message : String(err)
        }));
      }
    } finally {
      if (slot === 'A' && abortARef.current === controller) abortARef.current = null;
      if (slot === 'B' && abortBRef.current === controller) abortBRef.current = null;
    }
  };

  const isAnyStreaming = slotA.status === 'streaming' || slotB.status === 'streaming';
  const sameChannel = Boolean(channelAId && channelBId && channelAId === channelBId);
  const canStart = Boolean(channelAId && channelBId && !sameChannel && !isAnyStreaming);

  const handleStartCompare = async () => {
    if (!canStart) return;
    const epoch = ++epochRef.current;
    const targetChartId = chart.chartId;
    await Promise.allSettled([
      runSlot('A', Number(channelAId), epoch, targetChartId),
      runSlot('B', Number(channelBId), epoch, targetChartId)
    ]);
    if (epoch === epochRef.current && activeChartIdRef.current === targetChartId) {
      await onCompleted();
    }
  };

  const handleRetrySlot = async (slot: CompareSlotId) => {
    const rawId = slot === 'A' ? channelAId : channelBId;
    if (!rawId) return;
    const epoch = epochRef.current;
    const targetChartId = chart.chartId;
    await runSlot(slot, Number(rawId), epoch, targetChartId);
    if (epoch === epochRef.current && activeChartIdRef.current === targetChartId) {
      await onCompleted();
    }
  };

  const handleStopAll = () => {
    epochRef.current += 1;
    abortARef.current?.abort();
    abortBRef.current?.abort();
    abortARef.current = null;
    abortBRef.current = null;
    setSlotA((prev) => (prev.status === 'streaming' ? { ...prev, status: 'aborted' } : prev));
    setSlotB((prev) => (prev.status === 'streaming' ? { ...prev, status: 'aborted' } : prev));
  };

  const renderSlotCard = (slot: CompareSlotId, configId: string, state: CompareSlotState) => {
    const cfg = aiConfigs.find((item) => String(item.id) === configId) ?? null;
    const statusMeta = SLOT_STATUS_META[state.status];
    return (
      <article
        key={slot}
        data-testid={`compare-slot-${slot}`}
        className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-2.5 text-xs leading-relaxed"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border-subtle pb-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <Badge tone="neutral" className="shrink-0">
              模型 {slot}
            </Badge>
            <span className="truncate font-semibold text-ink-primary">
              {cfg ? `${cfg.name}（${cfg.model}）` : '未选择渠道'}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
            {(state.status === 'error' || state.status === 'aborted') && (
              <button
                type="button"
                aria-label={`重试模型 ${slot}`}
                disabled={!configId}
                onClick={() => void handleRetrySlot(slot)}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-ink-muted hover:bg-surface-elevated hover:text-ink-primary disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>重试</span>
              </button>
            )}
            {state.text && (
              <button
                type="button"
                aria-label={`复制模型 ${slot} 内容`}
                onClick={() => onCopyText(state.text)}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-ink-muted hover:bg-surface-elevated hover:text-ink-primary cursor-pointer"
              >
                <Copy className="h-3 w-3" aria-hidden="true" />
                <span>复制</span>
              </button>
            )}
          </div>
        </div>

        {state.reasoning && (
          <details className="rounded border border-border-subtle bg-surface-elevated p-2 text-[11px] text-ink-muted">
            <summary className="cursor-pointer font-medium">深度推理过程</summary>
            <div className="mt-1 whitespace-pre-wrap">{state.reasoning}</div>
          </details>
        )}

        {state.error && (
          <div
            role="alert"
            className="rounded border border-accent-primary-border bg-accent-primary-soft px-2 py-1.5 text-[11px] text-accent-primary"
          >
            {state.error}
          </div>
        )}

        {state.text ? (
          <div className="min-w-0 break-words">
            <MarkdownProse content={state.text} />
          </div>
        ) : state.status === 'streaming' ? (
          <div className="text-ink-muted">正在推演中…</div>
        ) : state.status === 'idle' ? (
          <div className="text-ink-muted">点击「开始对比」并行获取该渠道解读。</div>
        ) : null}
      </article>
    );
  };

  return (
    <div
      data-testid="dual-model-compare-panel"
      className="flex min-w-0 flex-col gap-2.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-2.5"
    >
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1 text-xs">
          <label htmlFor={selectAId} className="font-medium text-ink-secondary">
            对比渠道 A
          </label>
          <Select value={channelAId} onValueChange={setChannelAId} disabled={isAnyStreaming}>
            <SelectTrigger id={selectAId} aria-label="对比渠道 A" className="h-8 w-full min-w-0 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {aiConfigs.map((cfg) => (
                <SelectItem
                  key={cfg.id}
                  value={String(cfg.id)}
                  disabled={String(cfg.id) === channelBId}
                >
                  {cfg.name}（{cfg.model}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex min-w-0 flex-col gap-1 text-xs">
          <label htmlFor={selectBId} className="font-medium text-ink-secondary">
            对比渠道 B
          </label>
          <Select value={channelBId} onValueChange={setChannelBId} disabled={isAnyStreaming}>
            <SelectTrigger id={selectBId} aria-label="对比渠道 B" className="h-8 w-full min-w-0 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {aiConfigs.map((cfg) => (
                <SelectItem
                  key={cfg.id}
                  value={String(cfg.id)}
                  disabled={String(cfg.id) === channelAId}
                >
                  {cfg.name}（{cfg.model}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
        <span>两路结果完成后将各自按渠道标识自动写入本卦解读记录</span>
        {isAnyStreaming ? (
          <Button size="sm" variant="danger" onClick={handleStopAll}>
            <Square className="h-3 w-3" aria-hidden="true" />
            <span>停止全部</span>
          </Button>
        ) : (
          <Button size="sm" disabled={!canStart} onClick={() => void handleStartCompare()}>
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>开始对比</span>
          </Button>
        )}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-2.5 lg:grid-cols-2">
        {renderSlotCard('A', channelAId, slotA)}
        {renderSlotCard('B', channelBId, slotB)}
      </div>
    </div>
  );
}
