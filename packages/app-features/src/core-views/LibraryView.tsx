import { getHexagramDetail, getMeta, type ChartResult, type HexagramDetail } from '@yijing/core';
import type { ReadingRecord } from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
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
  type HexagramLineTuple
} from '@yijing/ui';
import { ArrowLeft, BookOpen, History, Search, SlidersHorizontal, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { AppHostAdapter } from '../host/types';
import { getJiaoHexNumber, searchLibrary, type LibrarySearchMatch } from '../lib/libraryIndex';
import { OUTCOME_META } from '../lib/labels';

/** 错 / 综 / 互 / 交关联键。 */
type RelationKey = 'hu' | 'cuo' | 'zong' | 'jiao';

const RELATION_LABELS: Record<RelationKey, string> = {
  hu: '互卦',
  cuo: '错卦',
  zong: '综卦',
  jiao: '交卦'
};

/** 解析四关联卦序（交卦由 binary 上下经卦互易计算）。 */
function resolveRelationNumber(detail: HexagramDetail, key: RelationKey): number {
  if (key === 'jiao') return getJiaoHexNumber(detail.binary);
  return detail.relations[key].number;
}

/** LibraryView 64 卦典籍库属性。 */
export interface LibraryViewProps {
  initialHexagramNumber?: number | null;
  onSelectHexagram?: (num: number | null) => void;
  host?: AppHostAdapter;
  onOpenReading?: (chart: ChartResult) => void;
  onCastFromHexagram?: (lines: HexagramLineTuple, hexFullName: string) => void;
}

const META = getMeta();
const PALACES = ['乾', '兑', '离', '震', '巽', '坎', '艮', '坤'] as const;

/**
 * 六十四卦交互式典籍库视图：支持按文王序/八宫序排布，按八宫、上卦、下卦与关键词实时筛选，
 * 点击任意卦象展开完整经传原文（卦辞/彖传/大象/六爻爻辞与小象）、互错综关联及静态京房纳甲表。
 *
 * @param props 可选初始定位卦序（供全局命令面板直达）
 * @returns 典籍库视图
 */
export function LibraryView({
  initialHexagramNumber = null,
  onSelectHexagram,
  host,
  onOpenReading,
  onCastFromHexagram
}: LibraryViewProps) {
  const [groupMode, setGroupMode] = useState<'wenwang' | 'palace'>('wenwang');
  const [palaceFilter, setPalaceFilter] = useState<string>('');
  const [upperFilter, setUpperFilter] = useState<string>('');
  const [lowerFilter, setLowerFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedNumber, setSelectedNumber] = useState<number | null>(initialHexagramNumber);
  const [matchedReadings, setMatchedReadings] = useState<ReadingRecord[]>([]);
  /** 抽屉内浏览历史栈（跳转到关联卦前的卦序）。 */
  const [historyStack, setHistoryStack] = useState<number[]>([]);
  /** 经文对照面板当前展开的关联键。 */
  const [relationKey, setRelationKey] = useState<RelationKey | null>(null);

  useEffect(() => {
    setSelectedNumber(initialHexagramNumber);
  }, [initialHexagramNumber]);

  const selectHex = (num: number | null, pushHistory = false) => {
    if (pushHistory && selectedNumber !== null && num !== null) {
      setHistoryStack((prev) => [...prev, selectedNumber]);
    }
    if (num === null) {
      setHistoryStack([]);
      setRelationKey(null);
    }
    setSelectedNumber(num);
    onSelectHexagram?.(num);
  };

  const goBack = () => {
    const prev = historyStack[historyStack.length - 1];
    if (prev === undefined) return;
    setHistoryStack((stack) => stack.slice(0, -1));
    setSelectedNumber(prev);
    onSelectHexagram?.(prev);
  };

  /** 全经传全文检索命中摘录（卦序 → 命中列表）。 */
  const searchMatches = useMemo(() => searchLibrary(search), [search]);

  const filtered = useMemo(() => {
    const kw = search.trim();
    return META.hexagramsSummary.filter((hex) => {
      if (palaceFilter && hex.palace !== palaceFilter) return false;
      if (upperFilter && hex.upperTrigram !== upperFilter) return false;
      if (lowerFilter && hex.lowerTrigram !== lowerFilter) return false;
      if (kw && !searchMatches.has(hex.number)) return false;
      return true;
    });
  }, [lowerFilter, palaceFilter, search, searchMatches, upperFilter]);

  const groupedByPalace = useMemo(() => {
    return PALACES.map((palace) => ({
      palace,
      items: filtered.filter((hex) => hex.palace === palace)
    })).filter((g) => g.items.length > 0);
  }, [filtered]);

  const filtersCount = [palaceFilter, upperFilter, lowerFilter].filter(Boolean).length;
  const resetFilters = () => {
    setPalaceFilter('');
    setUpperFilter('');
    setLowerFilter('');
  };

  const detail: HexagramDetail | null = useMemo(() => {
    if (!selectedNumber) return null;
    return getHexagramDetail(selectedNumber);
  }, [selectedNumber]);

  useEffect(() => {
    if (!host || !detail) {
      setMatchedReadings([]);
      return;
    }
    let cancelled = false;
    void host.storage
      .listReadings({ search: detail.fullName, limit: 12 })
      .then((res) => {
        if (cancelled) return;
        setMatchedReadings(
          res.items.filter(
            (r) => r.benName === detail.fullName || r.bianName === detail.fullName
          )
        );
      })
      .catch(() => {
        if (!cancelled) setMatchedReadings([]);
      });
    return () => {
      cancelled = true;
    };
  }, [detail, host]);

  const renderCard = (hex: (typeof META.hexagramsSummary)[number]) => {
    const hits: LibrarySearchMatch[] = searchMatches.get(hex.number)?.snippets ?? [];
    return (
      <button
        key={hex.number}
        type="button"
        data-hex-number={hex.number}
        onClick={() => selectHex(hex.number)}
        className="flex w-full min-w-0 flex-col gap-1.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-2.5 text-left transition-colors hover:border-accent-primary-border hover:bg-surface-elevated sm:p-3 cursor-pointer"
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="shrink-0 font-serif text-xl leading-none text-ink-primary">{hex.unicode}</span>
          <span className="shrink-0 font-mono text-[11px] text-ink-muted">#{hex.number}</span>
        </div>
        <div className="min-w-0 truncate font-serif text-sm font-bold text-ink-primary">{hex.fullName}</div>
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-ink-muted">
          <span>
            {hex.palace}宫·{hex.palaceRank}
          </span>
          {hex.isLiuchong && <Badge tone="warn">六冲</Badge>}
          {hex.isLiuhe && <Badge tone="good">六合</Badge>}
        </div>
        {hits.length > 0 && (
          <div data-testid={`library-match-${hex.number}`} className="flex min-w-0 flex-col gap-0.5">
            {hits.map((hit) => (
              <span
                key={`${hit.kind}-${hit.linePosition ?? 0}`}
                className="truncate rounded bg-accent-primary-soft px-1.5 py-0.5 font-serif text-[11px] text-accent-primary"
              >
                {hit.linePosition !== null ? `${hit.kind}·${hit.snippet}` : hit.snippet}
              </span>
            ))}
          </div>
        )}
      </button>
    );
  };

  return (
     <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 p-3 sm:gap-4 sm:p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl font-bold tracking-wide text-ink-primary">
            《周易》六十四卦典籍库
          </h1>
          <p className="mt-0.5 text-xs text-ink-muted">
            完整收录 64 卦经传原典、384 爻辞小象与静态京房纳甲八宫世应（当前展示 {filtered.length} / 64 卦）
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={groupMode === 'wenwang' ? 'primary' : 'outline'}
            onClick={() => setGroupMode('wenwang')}
          >
            文王序（1-64）
          </Button>
          <Button
            size="sm"
            variant={groupMode === 'palace' ? 'primary' : 'outline'}
            onClick={() => setGroupMode('palace')}
          >
            京房八宫序
          </Button>
        </div>
      </header>

      {/* 筛选栏：搜索始终展示，其余筛选在手机端折叠到可展开面板 */}
      <Card>
        <CardContent className="flex flex-col gap-2.5 p-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-ink-muted" />
              <Input
                aria-label="搜索六十四卦"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="输入卦名、拼音、序号、卦辞、爻辞或经传关键词…"
                className="min-w-0 pl-8"
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="library-filter-toggle"
              aria-expanded={filtersOpen}
              aria-controls="library-filter-panel"
              onClick={() => setFiltersOpen((prev) => !prev)}
              className="shrink-0 md:hidden"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>筛选</span>
              {filtersCount > 0 && (
                <span
                  data-testid="library-filter-count"
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-primary-soft px-1 font-mono text-[10px] text-accent-primary"
                >
                  {filtersCount}
                </span>
              )}
            </Button>
          </div>

          <div
            id="library-filter-panel"
            data-testid="library-filter-panel"
            data-state={filtersOpen ? 'open' : 'closed'}
            className={`${filtersOpen ? 'grid' : 'hidden'} min-w-0 gap-2.5 md:grid md:grid-cols-3`}
          >
            <Select
              value={palaceFilter || '__all__'}
              onValueChange={(v) => setPalaceFilter(v === '__all__' ? '' : v)}
            >
              <SelectTrigger aria-label="按八宫筛选" className="h-9 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部八宫</SelectItem>
                {PALACES.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}宫八卦
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={upperFilter || '__all__'}
              onValueChange={(v) => setUpperFilter(v === '__all__' ? '' : v)}
            >
              <SelectTrigger aria-label="按上卦筛选" className="h-9 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部上卦（外卦）</SelectItem>
                {META.trigrams.map((t) => (
                  <SelectItem key={t.name} value={t.name}>
                    上{t.name}（{t.nature}·{t.element}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={lowerFilter || '__all__'}
              onValueChange={(v) => setLowerFilter(v === '__all__' ? '' : v)}
            >
              <SelectTrigger aria-label="按下卦筛选" className="h-9 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部下卦（内卦）</SelectItem>
                {META.trigrams.map((t) => (
                  <SelectItem key={t.name} value={t.name}>
                    下{t.name}（{t.nature}·{t.element}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 md:col-span-3">
              <span
                data-testid="library-filter-status"
                className="text-[11px] text-ink-muted"
              >
                已启用筛选：{filtersCount} 项
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={filtersCount === 0}
                onClick={resetFilters}
              >
                重置筛选
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 64 卦交互矩阵 */}
      {groupMode === 'wenwang' ? (
        <div
          data-testid="hexagram-matrix"
          className="grid min-w-0 grid-cols-2 gap-2 sm:gap-2.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8"
        >
          {filtered.map(renderCard)}
        </div>
      ) : (
        <div className="flex flex-col gap-5" data-testid="hexagram-palace-groups">
          {groupedByPalace.map((group) => (
            <section key={group.palace} className="flex flex-col gap-2">
              <h2 className="font-serif text-sm font-bold text-ink-primary">
                {group.palace}宫八卦（{group.items.length}）
              </h2>
              <div className="grid min-w-0 grid-cols-2 gap-2 sm:gap-2.5 sm:grid-cols-4 md:grid-cols-8">
                {group.items.map(renderCard)}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* 卦象详情抽屉 */}
      <Sheet open={detail !== null} onOpenChange={(open) => !open && selectHex(null)}>
        <SheetContent responsive className="md:max-w-xl overflow-y-auto">
          {detail && (
            <>
              <SheetHeader>
                {historyStack.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="library-back-button"
                    onClick={goBack}
                    className="mb-1 self-start"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>返回上一卦</span>
                  </Button>
                )}
                <div className="flex min-w-0 flex-wrap items-start gap-2">
                  <span className="shrink-0 font-serif text-3xl text-ink-primary">{detail.unicode}</span>
                  <div className="min-w-0 flex-1">
                    <SheetTitle>
                      第 {detail.number} 卦 · {detail.fullName}（{detail.pinyin}）
                    </SheetTitle>
                    <SheetDescription>
                      {detail.palace}宫（{detail.palaceElement}）· {detail.palaceRank} · 上
                      {detail.upperTrigram}下{detail.lowerTrigram} · 世在第{detail.shiLine}爻 / 应在
                      第{detail.yingLine}爻
                    </SheetDescription>
                  </div>
                </div>
              </SheetHeader>

              <div className="flex flex-col gap-4 text-xs leading-relaxed">
                {/* 互/错/综/交快速跳转 */}
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <BookOpen className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => selectHex(detail.relations.hu.number, true)}
                  >
                    互卦：{detail.relations.hu.fullName}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => selectHex(detail.relations.cuo.number, true)}
                  >
                    错卦：{detail.relations.cuo.fullName}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => selectHex(detail.relations.zong.number, true)}
                  >
                    综卦：{detail.relations.zong.fullName}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => selectHex(getJiaoHexNumber(detail.binary), true)}
                  >
                    交卦：{getHexagramDetail(getJiaoHexNumber(detail.binary)).fullName}
                  </Button>
                  {onCastFromHexagram && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        const lines = detail.binary
                          .padEnd(6, '1')
                          .slice(0, 6)
                          .split('')
                          .map((bit) => (bit === '1' ? 7 : 8)) as HexagramLineTuple;
                        onCastFromHexagram(lines, detail.fullName);
                      }}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>以此卦进入古例排盘</span>
                    </Button>
                  )}
                </div>

                {/* 错 / 综 / 互 / 交经文对照面板 */}
                <div
                  data-testid="library-relations-panel"
                  className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="mr-1 font-serif text-xs font-semibold text-ink-primary">
                      关联卦经文对照：
                    </span>
                    {(Object.keys(RELATION_LABELS) as RelationKey[]).map((key) => (
                      <Button
                        key={key}
                        size="sm"
                        variant={relationKey === key ? 'primary' : 'outline'}
                        data-testid={`library-relation-tab-${key}`}
                        onClick={() => setRelationKey((prev) => (prev === key ? null : key))}
                      >
                        {RELATION_LABELS[key]}：{getHexagramDetail(resolveRelationNumber(detail, key)).fullName}
                      </Button>
                    ))}
                  </div>
                  {relationKey !== null && (
                    <RelationCompare
                      base={detail}
                      related={getHexagramDetail(resolveRelationNumber(detail, relationKey))}
                      label={RELATION_LABELS[relationKey]}
                      onEnter={(num) => selectHex(num, true)}
                    />
                  )}
                </div>

                {host && (
                  <div className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3">
                    <div className="mb-2 flex items-center gap-1.5 font-serif text-xs font-semibold text-ink-primary">
                      <History className="h-3.5 w-3.5 text-accent-secondary" />
                      <span>我的此卦记录（{matchedReadings.length}）</span>
                    </div>
                    {matchedReadings.length === 0 ? (
                      <p className="text-[11px] text-ink-muted">暂无以「{detail.fullName}」为本卦或变卦的个人卦录</p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {matchedReadings.map((rec) => (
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
                            <span className="flex min-w-0 items-center gap-1.5">
                              {rec.benName === detail.fullName ? (
                                <Badge tone="accent">本卦</Badge>
                              ) : (
                                <Badge tone="info">变卦</Badge>
                              )}
                              <span className="truncate font-medium text-ink-primary">
                                {rec.question || rec.chartId}
                              </span>
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              {rec.verification && (
                                <Badge tone={OUTCOME_META[rec.verification.outcome].tone}>
                                  {OUTCOME_META[rec.verification.outcome].label}
                                </Badge>
                              )}
                              <span className="font-mono text-[10px] text-ink-muted">
                                {rec.createdAt.slice(0, 10)}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* 原典经传 */}
                <div className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3.5">
                  <p>
                    <strong className="text-ink-primary">卦辞：</strong>
                    <span className="font-serif text-ink-primary">{detail.guaci}</span>
                  </p>
                  <p className="mt-2">
                    <strong className="text-ink-primary">彖传：</strong>
                    <span className="font-serif text-ink-secondary">{detail.tuanzhuan}</span>
                  </p>
                  <p className="mt-2">
                    <strong className="text-ink-primary">大象：</strong>
                    <span className="font-serif text-ink-secondary">{detail.daxiang}</span>
                  </p>
                  <p className="mt-2 text-ink-secondary">
                    <strong className="text-ink-primary">白话古注：</strong>
                    {detail.guaciPlain}
                  </p>
                </div>

                {/* 静态京房纳甲表 */}
                <div>
                  <h3 className="mb-2 font-serif text-sm font-semibold text-ink-primary">
                    静态京房纳甲与六爻经文
                  </h3>
                  <div className="flex flex-col gap-1.5">
                    {[...detail.staticNajia].reverse().map((line) => {
                      const matched =
                        searchMatches.get(detail.number)?.matchedLines.includes(line.position) ?? false;
                      return (
                      <div
                        key={line.position}
                        data-matched-line={matched ? 'true' : undefined}
                        className={`rounded-[var(--radius-control)] border p-2.5 ${
                          matched
                            ? 'border-accent-primary-border bg-accent-primary-soft'
                            : 'border-border-subtle bg-surface-panel'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-serif font-semibold text-ink-primary">
                              {line.label}
                            </span>
                            <span className="font-mono text-ink-secondary">
                              {line.liuqin} {line.ganzhi}
                              {line.element}
                            </span>
                            {line.isShi && <Badge tone="accent">世</Badge>}
                            {line.isYing && <Badge tone="info">应</Badge>}
                          </div>
                          <span className="font-mono text-[11px] text-ink-muted">
                            {line.bit === '1' ? '━━━' : '━ ━'}
                          </span>
                        </div>
                        <p className="mt-1 font-serif text-ink-primary">{line.yaoci}</p>
                        <p className="mt-0.5 text-ink-muted">{line.xiaoxiang}</p>
                      </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** 关联卦经文双栏对照卡（本卦 vs 关联卦：卦画、上下经卦、宫位世应、卦辞、大象与白话古注）。 */
function RelationCompare({
  base,
  related,
  label,
  onEnter
}: {
  base: HexagramDetail;
  related: HexagramDetail;
  label: string;
  onEnter: (num: number) => void;
}) {
  return (
    <div data-testid="library-relation-compare" className="mt-3 flex flex-col gap-2">
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        {[
          { hex: base, title: '本卦' },
          { hex: related, title: label }
        ].map(({ hex, title }) => (
          <div
            key={`${title}-${hex.number}`}
            className="min-w-0 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 font-serif text-2xl text-ink-primary">{hex.unicode}</span>
              <div className="min-w-0">
                <p className="truncate font-serif text-sm font-bold text-ink-primary">
                  {title} · 第 {hex.number} 卦 {hex.fullName}
                </p>
                <p className="text-[11px] text-ink-muted">
                  上{hex.upperTrigram}下{hex.lowerTrigram} · {hex.palace}宫（{hex.palaceElement}）·{' '}
                  {hex.palaceRank} · 世{hex.shiLine} / 应{hex.yingLine}
                </p>
              </div>
            </div>
            <p className="mt-2 font-serif text-ink-primary">
              <strong>卦辞：</strong>
              {hex.guaci}
            </p>
            <p className="mt-1 font-serif text-ink-secondary">
              <strong>大象：</strong>
              {hex.daxiang}
            </p>
            <p className="mt-1 text-ink-secondary">
              <strong>白话古注：</strong>
              {hex.guaciPlain}
            </p>
          </div>
        ))}
      </div>
      <Button
        size="sm"
        variant="secondary"
        data-testid="library-relation-enter"
        onClick={() => onEnter(related.number)}
        className="self-start"
      >
        进入该卦详情
      </Button>
    </div>
  );
}
