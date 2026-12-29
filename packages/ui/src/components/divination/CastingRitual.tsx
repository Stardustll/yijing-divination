import { ArrowUp, RotateCcw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { Badge } from '../primitives/Badge';
import { Button } from '../primitives/Button';
import { Switch } from '../primitives/Switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../primitives/Tabs';
import type { CastingMode, LinePosition, YaoValue } from './types';

/** 六爻完整爻值元组（严格自下而上：index 0 = 初爻，index 5 = 上爻）。 */
export type HexagramLineTuple = [YaoValue, YaoValue, YaoValue, YaoValue, YaoValue, YaoValue];

/** 起卦完成时附带的仪轨元信息。 */
export interface CastingCompleteMeta {
  mode: CastingMode;
  animated: boolean;
}

/** CastingRitual 组件属性。 */
export interface CastingRitualProps {
  mode?: CastingMode;
  defaultMode?: CastingMode;
  onModeChange?: (mode: CastingMode) => void;
  value?: (YaoValue | null)[];
  onChange?: (lines: (YaoValue | null)[]) => void;
  onComplete?: (lines: HexagramLineTuple, meta: CastingCompleteMeta) => void;
  defaultAnimated?: boolean;
  random?: () => number;
  className?: string;
}

type CoinFace = '背' | '字' | '待';

interface DayanTrace {
  changes: [number, number, number];
  remaining: number;
  yaoValue: YaoValue;
}

const EMPTY_LINES: (YaoValue | null)[] = [null, null, null, null, null, null];

const LINE_NAMES: Record<LinePosition, string> = {
  1: '初爻',
  2: '二爻',
  3: '三爻',
  4: '四爻',
  5: '五爻',
  6: '上爻'
};

const YAO_OPTIONS: readonly { value: YaoValue; name: string; symbol: string; short: string }[] = [
  { value: 6, name: '老阴', symbol: '✕', short: '6 老阴' },
  { value: 7, name: '少阳', symbol: '━', short: '7 少阳' },
  { value: 8, name: '少阴', symbol: '╍', short: '8 少阴' },
  { value: 9, name: '老阳', symbol: '○', short: '9 老阳' }
];

const VISUAL_POSITIONS_TOP_TO_BOTTOM: readonly LinePosition[] = [6, 5, 4, 3, 2, 1];
const UINT32_SPAN = 0x100000000;

/**
 * 默认同构密码学安全随机源，使用 Web Crypto CSPRNG 返回 [0, 1) 区间均匀随机数。
 *
 * @returns [0, 1) 区间均匀随机数
 */
function secureRandomUnit(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / UINT32_SPAN;
}

/**
 * 执行一次正统三钱摇卦（背=3阳、字=2阴，三钱之和 ∈ {6, 7, 8, 9}）。
 */
function tossThreeCoins(rng: () => number): { faces: [CoinFace, CoinFace, CoinFace]; value: YaoValue } {
  const faces = [0, 1, 2].map(() => (rng() < 0.5 ? '背' : '字')) as [CoinFace, CoinFace, CoinFace];
  const sum = faces.reduce<number>((acc, face) => acc + (face === '背' ? 3 : 2), 0) as YaoValue;
  return { faces, value: sum };
}

/**
 * 执行一次正统大衍筮法三变（五十策去一用四十九，分二、挂一、揲四、归奇，三变后余策除以四得 6/7/8/9）。
 * 分二区间长度严格取 4 的整数倍，使三变概率与 core 一致：6:1/16, 7:5/16, 8:7/16, 9:3/16。
 *
 * @param rng 返回 [0, 1) 区间均匀随机数的随机源
 * @returns 该爻三变明细
 */
export function castDayanLine(rng: () => number): DayanTrace {
  let stalks = 49;
  const changes: number[] = [];
  for (let step = 0; step < 3; step += 1) {
    const minLeft = 4;
    const span = Math.floor((stalks - 8) / 4) * 4;
    const left = minLeft + Math.floor(rng() * span);
    const rightAfterHang = stalks - left - 1;
    const leftRem = ((left - 1) % 4) + 1;
    const rightRem = ((rightAfterHang - 1) % 4) + 1;
    const removed = 1 + leftRem + rightRem;
    stalks -= removed;
    changes.push(removed);
  }
  const yaoValue = (stalks / 4) as YaoValue;
  return {
    changes: changes as [number, number, number],
    remaining: stalks,
    yaoValue
  };
}

/**
 * 渲染使用纯语义主题令牌的古铜钱 SVG（支持背/字/待三态）。
 */
function CoinSvg({ face, animate }: { face: CoinFace; animate: boolean }) {
  return (
    <svg
      width="68"
      height="68"
      viewBox="0 0 80 80"
      aria-label={`铜钱：${face}`}
      className={cn('shrink-0', animate && 'yijing-animate-coin')}
    >
      <circle
        cx="40"
        cy="40"
        r="36"
        fill="var(--ritual-coin-face)"
        stroke="var(--ritual-coin-ink)"
        strokeWidth="2.2"
      />
      <circle
        cx="40"
        cy="40"
        r="30"
        fill="none"
        stroke="var(--ritual-coin-rim)"
        strokeWidth="1.5"
      />
      <rect
        x="29"
        y="29"
        width="22"
        height="22"
        rx="1.5"
        fill="var(--surface-panel)"
        stroke="var(--ritual-coin-ink)"
        strokeWidth="2"
      />
      {face === '背' ? (
        <>
          <text x="19" y="43" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ritual-coin-ink)">
            背
          </text>
          <text x="61" y="43" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ritual-coin-ink)">
            阳
          </text>
        </>
      ) : face === '待' ? (
        <>
          <text x="40" y="21" textAnchor="middle" fontSize="10" fill="var(--ritual-coin-ink)">
            乾
          </text>
          <text x="40" y="66" textAnchor="middle" fontSize="10" fill="var(--ritual-coin-ink)">
            坤
          </text>
        </>
      ) : (
        <>
          <text x="40" y="21" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ritual-coin-ink)">
            易
          </text>
          <text x="40" y="67" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ritual-coin-ink)">
            道
          </text>
          <text x="61" y="43" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ritual-coin-ink)">
            通
          </text>
          <text x="19" y="43" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ritual-coin-ink)">
            宝
          </text>
        </>
      )}
    </svg>
  );
}

/**
 * 绘制单爻实时预览 SVG（未选显示虚线槽，已选显示阴阳与老阳○/老阴✕）。
 */
function LinePreviewSvg({ value }: { value: YaoValue | null }) {
  if (value === null) {
    return (
      <svg width="96" height="18" viewBox="0 0 96 18" aria-hidden="true" className="shrink-0">
        <rect
          x="2"
          y="4"
          width="74"
          height="9"
          rx="1.5"
          fill="none"
          stroke="var(--border-strong)"
          strokeDasharray="4 3"
          strokeWidth="1.2"
        />
      </svg>
    );
  }
  const isYang = value === 7 || value === 9;
  const isMoving = value === 6 || value === 9;
  const fill = isMoving ? 'var(--accent-primary)' : 'var(--ink-primary)';
  const mark = value === 9 ? '○' : value === 6 ? '✕' : '';

  return (
    <svg width="96" height="18" viewBox="0 0 96 18" aria-hidden="true" className="shrink-0">
      {isYang ? (
        <rect x="2" y="4" width="74" height="9" rx="1.5" fill={fill} />
      ) : (
        <>
          <rect x="2" y="4" width="32" height="9" rx="1.5" fill={fill} />
          <rect x="44" y="4" width="32" height="9" rx="1.5" fill={fill} />
        </>
      )}
      {mark && (
        <text
          x="86"
          y="13"
          textAnchor="middle"
          fontSize="12"
          fontWeight="700"
          fill="var(--accent-primary)"
        >
          {mark}
        </text>
      )}
    </svg>
  );
}

/**
 * 交互式起卦仪轨组件，集成三钱摇卦、大衍五十策筮法（支持仪轨动效/即刻模式切换）
 * 与「自下而上防倒置手动选爻器」（视觉自上爻至初爻排布，严格按 `[初爻..上爻]` 顺序输出）。
 *
 * @param props 起卦模式、动效开关、受控爻值与完成回调
 * @returns 起卦仪轨容器
 */
export function CastingRitual({
  mode,
  defaultMode = 'coins',
  onModeChange,
  value,
  onChange,
  onComplete,
  defaultAnimated = true,
  random,
  className
}: CastingRitualProps) {
  const rng = random ?? secureRandomUnit;
  const [internalMode, setInternalMode] = useState<CastingMode>(defaultMode);
  const [internalLines, setInternalLines] = useState<(YaoValue | null)[]>(EMPTY_LINES);
  const [animated, setAnimated] = useState(defaultAnimated);
  const [coinFaces, setCoinFaces] = useState<[CoinFace, CoinFace, CoinFace]>(['待', '待', '待']);
  const [lastDayan, setLastDayan] = useState<DayanTrace | null>(null);
  const [pulseTick, setPulseTick] = useState(0);
  const [isCasting, setIsCasting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeMode = mode ?? internalMode;
  // 受控传入单一 mode 且未提供 onModeChange 时（如梅花手动选爻页）不渲染无法切换的仪轨模式 Tab。
  const showModeTabs = mode === undefined || Boolean(onModeChange);
  const lines = value ?? internalLines;
  const filledCount = lines.filter((item) => item !== null).length;
  const isComplete = filledCount === 6;

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const updateLines = useCallback(
    (next: (YaoValue | null)[], emitIfFull: boolean) => {
      if (value === undefined) {
        setInternalLines(next);
      }
      onChange?.(next);
      if (emitIfFull && next.every((item): item is YaoValue => item !== null)) {
        onComplete?.(next as HexagramLineTuple, { mode: activeMode, animated });
      }
    },
    [activeMode, animated, onChange, onComplete, value]
  );

  const handleModeChange = (next: string) => {
    const castMode = next as CastingMode;
    if (timerRef.current) clearTimeout(timerRef.current);
    setIsCasting(false);
    setCoinFaces(['待', '待', '待']);
    setLastDayan(null);
    updateLines([...EMPTY_LINES], false);
    if (mode === undefined) {
      setInternalMode(castMode);
    }
    onModeChange?.(castMode);
  };

  const handleReset = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setIsCasting(false);
    setCoinFaces(['待', '待', '待']);
    setLastDayan(null);
    updateLines([...EMPTY_LINES], false);
  };

  const handleCoinStep = () => {
    if (isCasting) return;
    const nextIdx = lines.findIndex((item) => item === null);
    if (nextIdx === -1) return;
    const outcome = tossThreeCoins(rng);
    setPulseTick((prev) => prev + 1);
    const applyOutcome = () => {
      setIsCasting(false);
      setCoinFaces(outcome.faces);
      const next = [...lines];
      next[nextIdx] = outcome.value;
      updateLines(next, true);
    };
    if (animated) {
      setIsCasting(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(applyOutcome, 180);
    } else {
      applyOutcome();
    }
  };

  const handleInstantCast = (targetMode: 'coins' | 'dayan') => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setIsCasting(false);
    const generated: YaoValue[] = [];
    let finalFaces: [CoinFace, CoinFace, CoinFace] = ['待', '待', '待'];
    let finalDayan: DayanTrace | null = null;
    for (let i = 0; i < 6; i += 1) {
      if (targetMode === 'coins') {
        const res = tossThreeCoins(rng);
        generated.push(res.value);
        finalFaces = res.faces;
      } else {
        const res = castDayanLine(rng);
        generated.push(res.yaoValue);
        finalDayan = res;
      }
    }
    if (targetMode === 'coins') setCoinFaces(finalFaces);
    if (targetMode === 'dayan') setLastDayan(finalDayan);
    setPulseTick((prev) => prev + 1);
    updateLines(generated, true);
  };

  const handleDayanStep = () => {
    if (isCasting) return;
    const nextIdx = lines.findIndex((item) => item === null);
    if (nextIdx === -1) return;
    const trace = castDayanLine(rng);
    setPulseTick((prev) => prev + 1);
    const applyTrace = () => {
      setIsCasting(false);
      setLastDayan(trace);
      const next = [...lines];
      next[nextIdx] = trace.yaoValue;
      updateLines(next, true);
    };
    if (animated) {
      setIsCasting(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(applyTrace, 180);
    } else {
      applyTrace();
    }
  };

  const handleManualPick = (position: LinePosition, yaoValue: YaoValue) => {
    const next = [...lines];
    next[position - 1] = yaoValue;
    updateLines(next, false);
  };

  const handleManualSubmit = () => {
    if (!lines.every((item): item is YaoValue => item !== null)) return;
    onComplete?.(lines as HexagramLineTuple, { mode: 'manual', animated: false });
  };

  return (
    <section
      aria-label="起卦仪轨"
      className={cn(
        'flex flex-col gap-4 rounded-[var(--radius-panel)] border border-border-subtle bg-surface-panel p-5 text-ink-primary shadow-panel',
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-serif text-base font-semibold tracking-wide text-ink-primary">
            起卦仪轨
          </h3>
          <p className="text-xs text-ink-muted">
            严格自初爻（最底）起笔向上成卦，已完成 {filledCount} / 6 爻
          </p>
        </div>

        <div className="flex items-center gap-3">
          {activeMode !== 'manual' && (
            <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
              <Switch
                checked={animated}
                onCheckedChange={setAnimated}
                aria-label="切换仪轨动效与即刻模式"
              />
              <span>{animated ? '仪轨动效' : '即刻模式'}</span>
            </label>
          )}
          <Button variant="ghost" size="sm" onClick={handleReset} aria-label="重置起卦">
            <RotateCcw className="h-3.5 w-3.5" />
            <span>重置</span>
          </Button>
        </div>
      </div>

      <Tabs value={activeMode} onValueChange={handleModeChange}>
        {showModeTabs && (
          <TabsList className="w-full justify-start">
            <TabsTrigger value="coins">三钱摇卦</TabsTrigger>
            <TabsTrigger value="dayan">大衍筮法</TabsTrigger>
            <TabsTrigger value="manual">手动选爻（自下而上）</TabsTrigger>
          </TabsList>
        )}

        {/* 三钱摇卦 */}
        <TabsContent value="coins" className="flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-[1fr_auto]">
            <div className="flex flex-col items-center justify-center gap-4 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-5">
              <div className="flex items-center gap-4">
                {coinFaces.map((face, idx) => (
                  <CoinSvg key={`${idx}-${pulseTick}`} face={face} animate={animated && pulseTick > 0} />
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button onClick={handleCoinStep} disabled={isComplete || isCasting}>
                  <Sparkles className="h-4 w-4" />
                  <span>{isComplete ? '六爻已成' : `摇${LINE_NAMES[(filledCount + 1) as LinePosition]}`}</span>
                </Button>
                <Button variant="secondary" onClick={() => handleInstantCast('coins')}>
                  即刻成六爻
                </Button>
              </div>
            </div>

            <div className="flex flex-col justify-center gap-1.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas px-4 py-3">
              <span className="text-[11px] font-medium text-ink-muted">实时成卦（上→初）</span>
              {VISUAL_POSITIONS_TOP_TO_BOTTOM.map((pos) => (
                <div key={pos} className="flex items-center gap-2">
                  <span className="w-7 font-serif text-xs text-ink-muted">{LINE_NAMES[pos]}</span>
                  <LinePreviewSvg value={lines[pos - 1]} />
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* 大衍筮法 */}
        <TabsContent value="dayan" className="flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-[1fr_auto]">
            <div className="flex flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-5">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs text-ink-secondary">
                  <span className="font-serif font-semibold">大衍之数五十，其用四十有九</span>
                  {lastDayan && (
                    <Badge tone="accent">
                      余 {lastDayan.remaining} 策 → 得 {lastDayan.yaoValue}
                    </Badge>
                  )}
                </div>

                {/* 49 策直观分布条 */}
                <div
                  key={pulseTick}
                  className={cn(
                    'grid grid-cols-[repeat(49,minmax(0,1fr))] gap-0.5 py-3',
                    animated && pulseTick > 0 && 'yijing-animate-stalk'
                  )}
                  aria-hidden="true"
                >
                  {Array.from({ length: 49 }, (_, idx) => {
                    const isRemaining = lastDayan ? idx < lastDayan.remaining : true;
                    return (
                      <span
                        key={idx}
                        className={cn(
                          'h-8 rounded-full transition-colors',
                          isRemaining ? 'bg-ritual-stalk-active' : 'bg-ritual-stalk-base opacity-40'
                        )}
                      />
                    );
                  })}
                </div>

                {lastDayan && (
                  <p className="font-mono text-xs text-ink-muted">
                    三变归奇：第一变去 {lastDayan.changes[0]} ｜ 第二变去 {lastDayan.changes[1]} ｜
                    第三变去 {lastDayan.changes[2]}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={handleDayanStep} disabled={isComplete || isCasting}>
                  <Sparkles className="h-4 w-4" />
                  <span>
                    {isComplete ? '十八变已成' : `三变演${LINE_NAMES[(filledCount + 1) as LinePosition]}`}
                  </span>
                </Button>
                <Button variant="secondary" onClick={() => handleInstantCast('dayan')}>
                  即刻十八变成卦
                </Button>
              </div>
            </div>

            <div className="flex flex-col justify-center gap-1.5 rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas px-4 py-3">
              <span className="text-[11px] font-medium text-ink-muted">实时成卦（上→初）</span>
              {VISUAL_POSITIONS_TOP_TO_BOTTOM.map((pos) => (
                <div key={pos} className="flex items-center gap-2">
                  <span className="w-7 font-serif text-xs text-ink-muted">{LINE_NAMES[pos]}</span>
                  <LinePreviewSvg value={lines[pos - 1]} />
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* 自下而上防倒置手动选爻器 */}
        <TabsContent value="manual" className="flex flex-col gap-3">
          <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-accent-secondary-border bg-accent-secondary-soft px-3 py-2 text-xs text-accent-secondary">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <ArrowUp className="h-3.5 w-3.5" />
              <span>自下而上排布：最底行为第 1 爻（初爻），最顶行为第 6 爻（上爻），杜绝倒置误录</span>
            </span>
          </div>

          <div
            data-testid="manual-line-picker"
            className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-3"
          >
            {VISUAL_POSITIONS_TOP_TO_BOTTOM.map((pos) => {
              const currentValue = lines[pos - 1];
              return (
                <div
                  key={pos}
                  data-manual-line={pos}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel px-3 py-2"
                >
                  <div className="flex items-center gap-3">
                    <span className="w-16 font-serif text-xs font-semibold text-ink-primary">
                      {LINE_NAMES[pos]}
                      <span className="ml-1 font-mono text-[11px] font-normal text-ink-muted">
                        ({pos})
                      </span>
                    </span>
                    <LinePreviewSvg value={currentValue} />
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`选择${LINE_NAMES[pos]}爻值`}>
                    {YAO_OPTIONS.map((opt) => {
                      const selected = currentValue === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={selected}
                          aria-label={`${LINE_NAMES[pos]} ${opt.short}`}
                          onClick={() => handleManualPick(pos, opt.value)}
                          className={cn(
                            'inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition-colors cursor-pointer',
                            selected
                              ? opt.value === 6 || opt.value === 9
                                ? 'border-accent-primary bg-accent-primary-solid text-accent-primary-fg'
                                : 'border-accent-secondary bg-accent-secondary text-accent-secondary-fg'
                              : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:border-border-strong hover:text-ink-primary'
                          )}
                        >
                          <span className="font-mono font-semibold">{opt.value}</span>
                          <span>{opt.name}</span>
                          <span aria-hidden="true">{opt.symbol}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="font-mono text-xs text-ink-muted">
              当前爻值序列（初→上）：[{lines.map((item) => item ?? '·').join(', ')}]
            </span>
            <Button onClick={handleManualSubmit} disabled={!isComplete}>
              确认排盘
            </Button>
          </div>
        </TabsContent>
      </Tabs>
    </section>
  );
}
