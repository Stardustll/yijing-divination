import { memo, useMemo, useState, type KeyboardEvent } from 'react';
import { cn } from '../../lib/cn';
import { Badge, type BadgeTone } from '../primitives/Badge';
import type {
  DivinationSchool,
  HexagramChartViewProps,
  LineAnnotation,
  LineBadge,
  LinePosition,
  SanheGroup,
  TextRef
} from './types';

type LineHighlightRole =
  | 'none'
  | 'active'
  | 'shi-ying-pair'
  | 'sanhe-member'
  | 'ti-yong-group'
  | 'zhengying-pair';

interface HighlightState {
  lineRoles: Map<LinePosition, LineHighlightRole>;
  activeChangedLine: LinePosition | null;
  activeFushenLine: LinePosition | null;
  activeSanheIndexes: Set<number>;
  relationNotes: string[];
}

const SCHOOL_TITLES: Record<DivinationSchool, string> = {
  liuyao: '京房纳甲六爻',
  meihua: '梅花易数',
  zhouyi: '周易古筮'
};

const POS_SHORT_NAMES: Record<LinePosition, string> = {
  1: '初',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
  6: '上'
};

/**
 * 计算当前悬浮或选中爻位触发的派别联动高亮状态（世应、动变、伏神、三合局、体用经卦、正应）。
 */
function computeHighlightState(
  school: DivinationSchool,
  activePos: LinePosition | null,
  hoveredSanheIndex: number | null,
  lines: LineAnnotation[],
  sanhe: SanheGroup[]
): HighlightState {
  const lineRoles = new Map<LinePosition, LineHighlightRole>();
  const activeSanheIndexes = new Set<number>();
  const relationNotes: string[] = [];

  if (school === 'liuyao' && hoveredSanheIndex !== null && sanhe[hoveredSanheIndex]) {
    const group = sanhe[hoveredSanheIndex];
    activeSanheIndexes.add(hoveredSanheIndex);
    for (const pos of group.positions) {
      lineRoles.set(pos, 'sanhe-member');
    }
    relationNotes.push(
      `三合${group.element}局（${group.branches.join('')} · 第${group.positions.join('、')}爻）`
    );
    return {
      lineRoles,
      activeChangedLine: null,
      activeFushenLine: null,
      activeSanheIndexes,
      relationNotes
    };
  }

  if (activePos === null) {
    return {
      lineRoles,
      activeChangedLine: null,
      activeFushenLine: null,
      activeSanheIndexes,
      relationNotes
    };
  }

  lineRoles.set(activePos, 'active');
  const activeLine = lines.find((item) => item.position === activePos);
  let activeChangedLine: LinePosition | null = null;
  let activeFushenLine: LinePosition | null = null;

  if (activeLine && (activeLine.isMoving || activeLine.value === 6 || activeLine.value === 9)) {
    activeChangedLine = activePos;
    relationNotes.push(`第${activePos}爻动化变爻`);
  }

  if (school === 'liuyao' && activeLine) {
    if (activeLine.isShi) {
      const ying = lines.find((item) => item.isYing);
      if (ying) {
        lineRoles.set(ying.position, 'shi-ying-pair');
        relationNotes.push(`世爻联动应爻（第${ying.position}爻）`);
      }
    } else if (activeLine.isYing) {
      const shi = lines.find((item) => item.isShi);
      if (shi) {
        lineRoles.set(shi.position, 'shi-ying-pair');
        relationNotes.push(`应爻联动世爻（第${shi.position}爻）`);
      }
    }

    if (activeLine.fushen) {
      activeFushenLine = activePos;
      relationNotes.push(`飞伏联动：伏${activeLine.fushen.liuqin}${activeLine.fushen.ganzhi}`);
    }

    sanhe.forEach((group, groupIdx) => {
      if (group.positions.includes(activePos)) {
        activeSanheIndexes.add(groupIdx);
        for (const pos of group.positions) {
          if (pos !== activePos && !lineRoles.has(pos)) {
            lineRoles.set(pos, 'sanhe-member');
          }
        }
        relationNotes.push(`三合${group.element}局（${group.branches.join('')}）`);
      }
    });
  } else if (school === 'meihua') {
    const isUpper = activePos >= 4;
    const groupPositions: LinePosition[] = isUpper ? [4, 5, 6] : [1, 2, 3];
    for (const pos of groupPositions) {
      if (pos !== activePos) {
        lineRoles.set(pos, 'ti-yong-group');
      }
    }
    relationNotes.push(isUpper ? '上卦三爻同气' : '下卦三爻同气');
  } else if (school === 'zhouyi') {
    const partnerPos: LinePosition =
      activeLine?.partnerPosition ?? ((activePos <= 3 ? activePos + 3 : activePos - 3) as LinePosition);
    lineRoles.set(partnerPos, 'zhengying-pair');
    relationNotes.push(
      `第${activePos}爻与第${partnerPos}爻${activeLine?.zhengying ? '正应' : '相应位'}`
    );
  }

  return {
    lineRoles,
    activeChangedLine,
    activeFushenLine,
    activeSanheIndexes,
    relationNotes
  };
}

/**
 * 汇总六爻单爻的规则徽章列表：当已存在独立伏神槽位时自动过滤重复伏神徽章，并补齐旬空、月破、暗动、日破标记。
 */
function resolveLiuyaoBadges(line: LineAnnotation): LineBadge[] {
  const fushenPrefix = line.fushen ? `伏${line.fushen.liuqin}${line.fushen.branch}` : null;
  const result: LineBadge[] = (line.badges ?? []).filter((badge) => {
    if (!line.fushen) return true;
    if (badge.code === 'fushen' || badge.code.startsWith('fushen_')) return false;
    if (fushenPrefix && badge.label.startsWith(fushenPrefix)) return false;
    return true;
  });
  const existingLabels = new Set(result.map((badge) => badge.label));

  const appendIfMissing = (code: string, label: string, tone: BadgeTone) => {
    if (!existingLabels.has(label)) {
      existingLabels.add(label);
      result.push({ code, label, tone });
    }
  };

  if (line.isYuepo) appendIfMissing('yuepo', '月破', 'danger');
  if (line.isAndong) appendIfMissing('andong', '暗动', 'accent');
  if (line.isRipo) appendIfMissing('ripo', '日破', 'danger');
  if (line.isXunkong) {
    const label = line.xunkongType === '真空' ? '真空' : '旬空';
    appendIfMissing(
      line.xunkongType === '真空' ? 'xunkong_true' : 'xunkong_fake',
      label,
      line.xunkongType === '真空' ? 'danger' : 'warn'
    );
  }
  return result;
}

/**
 * 绘制单爻高精度 SVG 卦线（阳爻实线、阴爻断线，老阳 ○ 与老阴 ✕ 动爻标记）。
 */
function YaoSvgBar({
  bit,
  value,
  isMoving,
  isHighlighted,
  showMoveSlot = true,
  muted = false
}: {
  bit: '0' | '1';
  value?: 6 | 7 | 8 | 9;
  isMoving: boolean;
  isHighlighted: boolean;
  showMoveSlot?: boolean;
  muted?: boolean;
}) {
  const isYang = bit === '1';
  const fill = isMoving
    ? 'var(--accent-primary)'
    : isHighlighted
      ? 'var(--accent-secondary)'
      : muted
        ? 'var(--border-strong)'
        : 'var(--ink-primary)';
  const moveSymbol = showMoveSlot && isMoving ? (value === 9 || isYang ? '○' : '✕') : '';

  return (
    <svg
      width={showMoveSlot ? 80 : 62}
      height={18}
      viewBox={showMoveSlot ? '0 0 80 18' : '0 0 62 18'}
      aria-hidden="true"
      className={cn(
        'h-[18px] shrink-0 overflow-visible',
        showMoveSlot ? 'w-[72px] @[540px]:w-[80px]' : 'w-[56px] @[540px]:w-[62px]'
      )}
    >
      {isYang ? (
        <rect
          x="0"
          y="5"
          width="62"
          height="8"
          rx="1.5"
          fill={fill}
          className="transition-colors duration-150"
        />
      ) : (
        <>
          <rect
            x="0"
            y="5"
            width="26"
            height="8"
            rx="1.5"
            fill={fill}
            className="transition-colors duration-150"
          />
          <rect
            x="36"
            y="5"
            width="26"
            height="8"
            rx="1.5"
            fill={fill}
            className="transition-colors duration-150"
          />
        </>
      )}
      {moveSymbol && (
        <text
          x="72"
          y="13.5"
          textAnchor="middle"
          fontSize="12"
          fontWeight="700"
          fill="var(--accent-primary)"
          className="transition-colors duration-150"
          style={{ fontFamily: 'var(--font-family-serif)' }}
        >
          {moveSymbol}
        </text>
      )}
    </svg>
  );
}

/**
 * 高精度响应式交互式 SVG 排盘视图组件，完整支持京房六爻、梅花易数、周易古筮三派隔离渲染与多维联动高亮。
 *
 * @param props 排盘视图属性（含派别、本/互/变卦、六爻数组与交互回调）
 * @returns 交互式 SVG 卦盘容器
 */
export const HexagramSvgChart = memo(function HexagramSvgChart({
  school,
  ben,
  bian = null,
  hu = null,
  lines,
  sanhe = [],
  meihua,
  zhouyi,
  selectedLine = null,
  activeTextRefId = null,
  onLineSelect,
  onTextRefSelect,
  className
}: HexagramChartViewProps) {
  const [hoveredLine, setHoveredLine] = useState<LinePosition | null>(null);
  const [hoveredSanheIndex, setHoveredSanheIndex] = useState<number | null>(null);
  const [internalSelected, setInternalSelected] = useState<LinePosition | null>(null);

  const effectiveSelected = selectedLine !== null ? selectedLine : internalSelected;
  const activePos = hoveredLine ?? effectiveSelected;

  const highlight = useMemo(
    () =>
      computeHighlightState(
        school,
        activePos,
        hoveredSanheIndex,
        lines,
        school === 'liuyao' ? sanhe : []
      ),
    [school, activePos, hoveredSanheIndex, lines, sanhe]
  );

  // 严格按自上而下（上爻 6 → 初爻 1）视觉顺序绘制
  const visualLines = useMemo(
    () => [...lines].sort((a, b) => b.position - a.position),
    [lines]
  );

  const zhouyiFocusSet = useMemo(
    () => new Set<LinePosition>(zhouyi?.focusPositions ?? []),
    [zhouyi?.focusPositions]
  );

  const triggerLineSelect = (pos: LinePosition) => {
    setInternalSelected(pos);
    onLineSelect?.(pos);
  };

  const handleRowKeyDown = (pos: LinePosition) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      triggerLineSelect(pos);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = (
        event.key === 'ArrowUp' ? Math.min(6, pos + 1) : Math.max(1, pos - 1)
      ) as LinePosition;
      if (next !== pos) {
        triggerLineSelect(next);
        const container = event.currentTarget.parentElement;
        const target = container?.querySelector<HTMLElement>(`[data-line-row="${next}"]`);
        target?.focus();
      }
    }
  };

  const emitTextRef = (ref: TextRef) => {
    onTextRefSelect?.(ref);
  };

  const rowGridClass =
    school === 'liuyao'
      ? bian
        ? 'grid-cols-[minmax(0,1fr)_auto] @[540px]:grid-cols-[auto_auto_auto_minmax(0,1fr)]'
        : 'grid-cols-[minmax(0,1fr)_auto] @[540px]:grid-cols-[auto_auto_minmax(0,1fr)]'
      : school === 'zhouyi'
        ? bian
          ? 'grid-cols-1 @[540px]:grid-cols-[auto_auto_minmax(0,1fr)]'
          : 'grid-cols-1 @[540px]:grid-cols-[auto_minmax(0,1fr)]'
        : bian
          ? 'grid-cols-1 @[540px]:grid-cols-[auto_auto_minmax(0,1fr)]'
          : 'grid-cols-1';

  return (
    <section
      data-school={school}
      aria-label={`${SCHOOL_TITLES[school]}排盘视图`}
      className={cn(
        '@container flex flex-col gap-2.5 overflow-hidden rounded-[var(--radius-panel)] border border-border-subtle bg-surface-panel p-2.5 text-ink-primary shadow-panel @[540px]:gap-3.5 @[540px]:p-4',
        className
      )}
    >
      {/* 顶部卦名与派别头部 */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2.5 @[540px]:gap-3 @[540px]:pb-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="accent" className="hidden @[540px]:inline-flex">
              {SCHOOL_TITLES[school]}
            </Badge>
            <button
              type="button"
              onClick={() =>
                emitTextRef({
                  kind: 'guaci',
                  id: `guaci-ben-${ben.binary}`,
                  label: `${ben.fullName}·卦辞`,
                  hexagramName: ben.fullName
                })
              }
              className={cn(
                'font-serif text-base font-bold tracking-wide text-ink-primary hover:text-accent-primary transition-colors cursor-pointer text-left @[540px]:text-lg',
                activeTextRefId === `guaci-ben-${ben.binary}` && 'text-accent-primary underline underline-offset-4'
              )}
            >
              {ben.unicode ? `${ben.unicode} ` : ''}
              {ben.fullName}
            </button>

            {bian ? (
              <>
                <span className="font-serif text-xs font-medium text-ink-muted">之</span>
                <button
                  type="button"
                  onClick={() =>
                    emitTextRef({
                      kind: 'guaci',
                      id: `guaci-bian-${bian.binary}`,
                      label: `${bian.fullName}·卦辞`,
                      hexagramName: bian.fullName
                    })
                  }
                  className={cn(
                    'font-serif text-base font-semibold tracking-wide text-ink-secondary hover:text-accent-primary transition-colors cursor-pointer',
                    activeTextRefId === `guaci-bian-${bian.binary}` &&
                      'text-accent-primary underline underline-offset-4'
                  )}
                >
                  {bian.unicode ? `${bian.unicode} ` : ''}
                  {bian.fullName}
                </button>
              </>
            ) : (
              <Badge tone="neutral">六静卦</Badge>
            )}
          </div>

          {/* 派别隔离副标题信息 */}
          {school === 'liuyao' && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-secondary">
              {ben.palace && (
                <span>
                  {ben.palace}宫{ben.palaceElement ? `·${ben.palaceElement}` : ''}
                  {ben.palaceRank ? `·${ben.palaceRank}` : ''}
                </span>
              )}
              {ben.isLiuchong && <Badge tone="warn">六冲卦</Badge>}
              {ben.isLiuhe && <Badge tone="good">六合卦</Badge>}
              {bian?.isLiuchong && <Badge tone="outline">变六冲</Badge>}
              {bian?.isLiuhe && <Badge tone="outline">变六合</Badge>}
              {hu && (
                <span className="@[540px]:hidden text-[11px] text-ink-muted">
                  互卦：{hu.fullName}
                </span>
              )}
            </div>
          )}

          {school === 'meihua' && meihua && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-secondary">
              <Badge tone="info">
                {meihua.tiPosition === 'upper' ? '上体下用' : '下体上用'}
              </Badge>
              <span>
                体卦：{meihua.tiTrigram.name}
                {meihua.tiTrigram.symbol ?? ''}（{meihua.tiTrigram.element}
                {meihua.tiTrigram.strength ? `·${meihua.tiTrigram.strength}` : ''}）
              </span>
              {meihua.huFromChanged && <Badge tone="warn">乾坤无互·互其变卦</Badge>}
              {hu && (
                <span className="@[540px]:hidden text-[11px] text-ink-muted">
                  {meihua?.huFromChanged ? `互卦(变)：${hu.fullName}` : `互卦：${hu.fullName}`}
                </span>
              )}
            </div>
          )}

          {school === 'zhouyi' && zhouyi && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
              <button
                type="button"
                onClick={() =>
                  emitTextRef({
                    kind: 'rule',
                    id: 'zhouyi-rule',
                    label: zhouyi.ruleName
                  })
                }
                className="font-medium text-accent-secondary hover:underline cursor-pointer text-left"
              >
                {zhouyi.ruleName}
              </button>
              {hu && (
                <span className="@[540px]:hidden text-[11px] text-ink-muted">
                  互卦：{hu.fullName}
                </span>
              )}
            </div>
          )}
        </div>

        {/* 轻量化互卦缩略卡片（不抢本卦视觉主体） */}
        {hu && (
          <div
            data-testid="hexagram-hu-panel"
            className="hidden shrink-0 items-center gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated/70 px-2.5 py-1.5 @[540px]:flex"
          >
            <svg
              width="32"
              height="34"
              viewBox="0 0 32 34"
              role="img"
              aria-label={`互卦${hu.fullName}卦画`}
              className="h-[34px] w-[32px] shrink-0"
            >
              {[5, 4, 3, 2, 1, 0].map((idx, visualRow) => {
                const pos = (idx + 1) as LinePosition;
                const isYang = hu.binary[idx] === '1';
                const y = 2 + visualRow * 5.2;
                const fill = activePos === pos ? 'var(--accent-secondary)' : 'var(--ink-secondary)';
                return isYang ? (
                  <rect key={pos} x="2" y={y} width="28" height="2.8" rx="0.9" fill={fill} />
                ) : (
                  <g key={pos}>
                    <rect x="2" y={y} width="12" height="2.8" rx="0.9" fill={fill} />
                    <rect x="18" y={y} width="12" height="2.8" rx="0.9" fill={fill} />
                  </g>
                );
              })}
            </svg>
            <div className="flex flex-col gap-0.5 text-xs leading-tight">
              <span className="text-[10px] text-ink-muted">
                {school === 'meihua' && meihua?.huFromChanged ? '互卦（取变卦）' : '互卦'}
              </span>
              <span className="font-serif text-xs font-semibold text-ink-primary">
                {hu.unicode ? `${hu.unicode} ` : ''}
                {hu.fullName}
              </span>
              {school === 'meihua' && meihua?.huUpperTrigram && meihua?.huLowerTrigram && (
                <span className="text-[10px] text-ink-secondary">
                  {meihua.huUpperTrigram.name}({meihua.huUpperTrigram.element}) /{' '}
                  {meihua.huLowerTrigram.name}({meihua.huLowerTrigram.element})
                </span>
              )}
            </div>
          </div>
        )}
      </header>

      {/* 宽屏分轨列标尺（严格三派隔离，与下方六爻固定轨道像素对齐） */}
      <div
        aria-hidden="true"
        className={cn(
          'hidden @[540px]:grid items-center gap-x-2 @[740px]:gap-x-2.5 border-x border-transparent border-b border-b-border-subtle/70 px-2 pb-1 text-[10px] font-medium text-ink-muted',
          rowGridClass
        )}
      >
        <div className="col-start-1 col-end-2 flex shrink-0 items-center gap-x-1.5 @[540px]:gap-x-2">
          <span className="w-[30px] shrink-0">爻位</span>
          {school === 'liuyao' && (
            <>
              <span className="w-8 shrink-0">六神</span>
              <span className="w-[74px] shrink-0">六亲纳甲</span>
              <span className="w-[22px] shrink-0 text-center">世应</span>
            </>
          )}
          {school === 'meihua' && <span className="w-12 shrink-0 text-center">体用</span>}
          <span className="w-[80px] shrink-0">本卦</span>
        </div>
        {bian && (
          <div className="col-start-2 col-end-3 flex shrink-0 items-center gap-x-1.5">
            <span className="w-4 shrink-0" />
            <span className="w-[62px] shrink-0">变卦</span>
            {school === 'liuyao' && <span className="w-[74px] shrink-0">变爻</span>}
          </div>
        )}
        {school === 'liuyao' && (
          <span
            className={cn(
              'w-[22px] shrink-0 text-center',
              bian ? 'col-start-3 col-end-4 justify-self-center' : 'col-start-2 col-end-3 justify-self-center'
            )}
          >
            旺衰
          </span>
        )}
        {school === 'liuyao' && (
          <span
            className={cn(
              'text-right',
              bian ? 'hidden @[740px]:block col-start-4 col-end-5' : 'col-start-3 col-end-4'
            )}
          >
            标注
          </span>
        )}
        {school === 'zhouyi' && (
          <span className={cn('text-right', bian ? 'col-start-3 col-end-4' : 'col-start-2 col-end-3')}>
            爻象与辞
          </span>
        )}
      </div>

      {/* 六爻主盘面交互列表（自上而下：上爻 6 → 初爻 1） */}
      <div className="flex flex-col gap-1" role="list" aria-label="六爻爻位列表">
        {visualLines.map((line) => {
          const isMoving = Boolean(line.isMoving || line.value === 6 || line.value === 9);
          const role = highlight.lineRoles.get(line.position) ?? 'none';
          const isActive = role === 'active';
          const isLinked = role !== 'none' && !isActive;
          const isChangedHighlighted = highlight.activeChangedLine === line.position;
          const isFushenHighlighted = highlight.activeFushenLine === line.position;
          const changedBit: '0' | '1' =
            line.changed?.bit ??
            (bian ? ((bian.binary[line.position - 1] ?? line.bit) as '0' | '1') : line.bit);

          const meihuaTrigramRole =
            school === 'meihua' && meihua
              ? (line.position >= 4 ? 'upper' : 'lower') === meihua.tiPosition
                ? 'ti'
                : 'yong'
              : null;

          const liuyaoBadges = school === 'liuyao' ? resolveLiuyaoBadges(line) : [];
          const hasLiuyaoMeta = school === 'liuyao' && (Boolean(line.fushen) || liuyaoBadges.length > 0);
          const isZhouyiFocus =
            school === 'zhouyi' && (line.isPrimaryFocus || zhouyiFocusSet.has(line.position));
          const hasZhouyiMeta =
            school === 'zhouyi' &&
            (isZhouyiFocus ||
              Boolean(line.dangwei) ||
              Boolean(line.dezhong) ||
              Boolean(line.zhengying) ||
              Boolean(line.yaoci));

          return (
            <div
              key={line.position}
              role="listitem"
              tabIndex={0}
              data-line-row={line.position}
              data-highlight-role={role}
              data-moving={isMoving ? 'true' : 'false'}
              data-trigram-role={meihuaTrigramRole ?? undefined}
              onMouseEnter={() => setHoveredLine(line.position)}
              onMouseLeave={() => setHoveredLine(null)}
              onFocus={() => setHoveredLine(line.position)}
              onBlur={() => setHoveredLine(null)}
              onClick={() => triggerLineSelect(line.position)}
              onKeyDown={handleRowKeyDown(line.position)}
              className={cn(
                'group grid items-center gap-x-1.5 gap-y-1.5 rounded-[var(--radius-control)] border px-1.5 py-1.5 transition-colors cursor-pointer outline-none',
                '@[540px]:gap-x-2 @[540px]:gap-y-1.5 @[540px]:px-2 @[540px]:py-2 @[740px]:gap-x-2.5',
                'focus-visible:ring-2 focus-visible:ring-accent-secondary',
                rowGridClass,
                isActive
                  ? 'border-highlight-ring bg-highlight-bg'
                  : isLinked
                    ? 'border-accent-secondary-border bg-accent-secondary-soft'
                    : isMoving
                      ? 'border-accent-primary-border bg-moving-row-bg shadow-[inset_3px_0_0_var(--accent-primary)]'
                      : line.isShi
                        ? 'border-transparent bg-accent-primary-soft'
                        : 'border-transparent hover:border-border-subtle hover:bg-surface-elevated/70'
              )}
            >
              {/* 主干对齐轨：位序 → 六神/体用 → 六亲纳甲 → 世应 → 本卦爻画（全宽严格垂直对齐） */}
              <div
                data-line-track="primary"
                className="col-start-1 col-end-2 row-start-1 flex min-w-0 shrink-0 items-center gap-x-1 @[360px]:gap-x-1.5 @[540px]:gap-x-2"
              >
                <span className="w-7 shrink-0 font-serif text-xs font-semibold text-ink-muted @[540px]:w-[30px]">
                  {school === 'meihua' ? `${POS_SHORT_NAMES[line.position]}爻` : line.label}
                </span>

                {school === 'liuyao' && (
                  <>
                    <span className="w-7 shrink-0 whitespace-nowrap text-xs font-medium text-ink-secondary @[540px]:w-8">
                      {line.liushen ?? '—'}
                    </span>

                    <span className="w-[70px] shrink-0 whitespace-nowrap font-serif text-xs font-semibold text-ink-primary @[540px]:w-[74px]">
                      {line.liuqin ?? ''}
                      {line.ganzhi ?? ''}
                      {line.element ?? ''}
                    </span>

                    <div className="flex w-5 shrink-0 justify-center @[540px]:w-[22px]">
                      {line.isShi && (
                        <span
                          data-shi-ying="shi"
                          className={cn(
                            'inline-flex h-5 w-5 items-center justify-center rounded-md font-serif text-[11px] font-bold',
                            role === 'shi-ying-pair' || isActive
                              ? 'bg-accent-primary-solid text-accent-primary-fg'
                              : 'border border-accent-primary-border bg-accent-primary-soft text-accent-primary'
                          )}
                        >
                          世
                        </span>
                      )}
                      {line.isYing && (
                        <span
                          data-shi-ying="ying"
                          className={cn(
                            'inline-flex h-5 w-5 items-center justify-center rounded-md font-serif text-[11px] font-bold',
                            role === 'shi-ying-pair' || isActive
                              ? 'bg-accent-secondary text-accent-secondary-fg'
                              : 'border border-accent-secondary-border bg-accent-secondary-soft text-accent-secondary'
                          )}
                        >
                          应
                        </span>
                      )}
                    </div>
                  </>
                )}

                {school === 'meihua' && meihuaTrigramRole && (
                  <Badge
                    tone={meihuaTrigramRole === 'ti' ? 'info' : 'accent'}
                    className="w-12 shrink-0 justify-center"
                  >
                    {meihuaTrigramRole === 'ti' ? '体卦' : '用卦'}
                  </Badge>
                )}

                <YaoSvgBar
                  bit={line.bit}
                  value={line.value}
                  isMoving={isMoving}
                  isHighlighted={isActive || isLinked}
                  showMoveSlot
                />
              </div>

              {/* 变卦轨：窄屏仅动爻缩进展示，宽屏固定第 2 列对齐；静爻降噪、动爻突出，去双重红框 */}
              {bian && (
                <div
                  data-changed-line={line.position}
                  data-changed-highlighted={isChangedHighlighted ? 'true' : 'false'}
                  className={cn(
                    'shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] py-0.5 transition-colors',
                    isMoving
                      ? cn(
                          'flex ml-7 justify-self-start @[540px]:col-start-2 @[540px]:col-end-3 @[540px]:row-start-1 @[540px]:ml-0',
                          school === 'liuyao' ? 'col-start-1 col-end-3' : 'col-start-1 col-end-2'
                        )
                      : 'hidden @[540px]:flex @[540px]:col-start-2 @[540px]:col-end-3 @[540px]:row-start-1',
                    isChangedHighlighted && 'bg-accent-primary-soft ring-1 ring-accent-primary-border px-1.5 -mx-1.5 @[540px]:px-1 @[540px]:-mx-1'
                  )}
                >
                  <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true" className="w-4 shrink-0">
                    {isMoving ? (
                      <path
                        d="M1.5 7 H13.5 M10 3.5 L14 7 L10 10.5"
                        fill="none"
                        stroke="var(--accent-primary)"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ) : (
                      <circle cx="8" cy="7" r="1.3" fill="var(--border-strong)" />
                    )}
                  </svg>
                  <YaoSvgBar
                    bit={changedBit}
                    isMoving={false}
                    isHighlighted={isChangedHighlighted}
                    showMoveSlot={false}
                    muted={!isMoving}
                  />
                  {school === 'liuyao' && (
                    <span
                      className={cn(
                        'w-[74px] shrink-0 whitespace-nowrap font-serif text-xs',
                        isMoving ? 'font-semibold text-ink-primary' : 'text-ink-muted'
                      )}
                    >
                      {line.changed
                        ? `${line.changed.liuqin ?? ''}${line.changed.ganzhi ?? ''}${line.changed.element ?? ''}`
                        : ''}
                    </span>
                  )}
                </div>
              )}

              {/* 六爻旺衰固定印章槽：全宽独立成列，避免挤压规则徽章 */}
              {school === 'liuyao' && (
                <div
                  className={cn(
                    'col-start-2 col-end-3 row-start-1 flex w-5 shrink-0 justify-center justify-self-end @[540px]:w-[22px] @[540px]:justify-self-center',
                    bian ? '@[540px]:col-start-3 @[540px]:col-end-4' : '@[540px]:col-start-2 @[540px]:col-end-3'
                  )}
                >
                  {line.monthStrength && (
                    <span
                      data-month-strength={line.monthStrength}
                      className={cn(
                        'inline-flex h-5 w-5 items-center justify-center rounded border text-[11px] font-medium leading-none',
                        line.monthStrength === '旺' || line.monthStrength === '相'
                          ? 'border-accent-jade-border bg-accent-jade-soft text-accent-jade'
                          : 'border-border-subtle bg-surface-elevated text-ink-muted'
                      )}
                    >
                      {line.monthStrength}
                    </span>
                  )}
                </div>
              )}

              {/* 六爻次级标注轨（伏神 + 去重规则徽章）：窄/中宽独立换行对齐，超宽自动落最右弹性列折行，绝不重叠 */}
              {hasLiuyaoMeta && (
                <div
                  data-line-track="annotations"
                  className={cn(
                    'col-start-1 col-end-3 flex min-w-0 max-w-full flex-wrap items-center gap-1 pl-7',
                    bian
                      ? '@[540px]:col-start-1 @[540px]:col-end-5 @[540px]:row-start-2 @[540px]:pl-[38px] @[740px]:col-start-4 @[740px]:col-end-5 @[740px]:row-start-1 @[740px]:pl-0 @[740px]:justify-end'
                      : '@[540px]:col-start-3 @[540px]:col-end-4 @[540px]:row-start-1 @[540px]:pl-0 @[540px]:justify-end'
                  )}
                >
                  {line.fushen && (
                    <button
                      type="button"
                      data-fushen-for={line.position}
                      data-fushen-highlighted={isFushenHighlighted ? 'true' : 'false'}
                      onClick={(event) => {
                        event.stopPropagation();
                        emitTextRef({
                          kind: 'fushen',
                          id: `fushen-${line.position}`,
                          label: `伏神·${line.fushen!.liuqin}${line.fushen!.ganzhi}${line.fushen!.element}`,
                          position: line.position
                        });
                      }}
                      className={cn(
                        'inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium leading-tight whitespace-nowrap transition-colors cursor-pointer @[540px]:text-[11px]',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary',
                        isFushenHighlighted
                          ? 'border-accent-secondary bg-accent-secondary-soft text-accent-secondary'
                          : 'border-accent-ochre-border bg-accent-ochre-soft text-accent-ochre hover:border-accent-ochre'
                      )}
                    >
                      伏{line.fushen.liuqin}
                      {line.fushen.branch}
                      {line.fushen.element}
                    </button>
                  )}
                  {liuyaoBadges.map((badge) => (
                    <button
                      key={`${line.position}-${badge.code}-${badge.label}`}
                      type="button"
                      title={badge.classicNote}
                      onClick={(event) => {
                        event.stopPropagation();
                        emitTextRef({
                          kind: 'rule',
                          id: badge.code,
                          label: badge.label,
                          position: line.position
                        });
                      }}
                      className="cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-secondary"
                    >
                      <Badge
                        tone={badge.tone ?? 'neutral'}
                        className="px-1.5 text-[10px] @[540px]:px-2 @[540px]:text-[11px]"
                      >
                        {badge.label}
                      </Badge>
                    </button>
                  ))}
                </div>
              )}

              {/* 周易次级标注轨：主占/当位/得中/正应 + 爻辞链接 */}
              {hasZhouyiMeta && (
                <div
                  data-line-track="annotations"
                  className={cn(
                    'col-start-1 col-end-2 flex min-w-0 max-w-full flex-wrap items-center gap-1.5 pl-7 @[540px]:row-start-1 @[540px]:pl-0 @[540px]:justify-end',
                    bian ? '@[540px]:col-start-3 @[540px]:col-end-4' : '@[540px]:col-start-2 @[540px]:col-end-3'
                  )}
                >
                  {isZhouyiFocus && <Badge tone="accent">主占</Badge>}
                  {line.dangwei && <Badge tone="good">当位</Badge>}
                  {line.dezhong && <Badge tone="info">得中</Badge>}
                  {line.zhengying && <Badge tone="outline">正应</Badge>}
                  {line.yaoci && (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        emitTextRef({
                          kind: 'yaoci',
                          id: `yaoci-${line.position}`,
                          label: `${ben.fullName}·${line.label}`,
                          position: line.position,
                          hexagramName: ben.fullName
                        });
                      }}
                      className="min-w-0 max-w-full truncate font-serif text-xs text-ink-secondary hover:text-accent-primary cursor-pointer @[540px]:max-w-52"
                    >
                      {line.yaoci}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 联动状态指示条 */}
      {highlight.relationNotes.length > 0 && (
        <div
          data-testid="hexagram-linkage-bar"
          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-accent-secondary-border bg-accent-secondary-soft px-3 py-2 text-xs text-accent-secondary"
        >
          <span className="font-semibold">联动关系：</span>
          <span>{highlight.relationNotes.join(' ｜ ')}</span>
        </div>
      )}

      {/* 六爻专属底部：三合局互动条 */}
      {school === 'liuyao' && sanhe.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
          <span className="text-xs font-medium text-ink-muted">三合局</span>
          {sanhe.map((group, idx) => {
            const isGroupActive = highlight.activeSanheIndexes.has(idx);
            return (
              <button
                key={`${group.branches.join('')}-${idx}`}
                type="button"
                data-sanhe-index={idx}
                data-sanhe-highlighted={isGroupActive ? 'true' : 'false'}
                onMouseEnter={() => setHoveredSanheIndex(idx)}
                onMouseLeave={() => setHoveredSanheIndex(null)}
                onFocus={() => setHoveredSanheIndex(idx)}
                onBlur={() => setHoveredSanheIndex(null)}
                onClick={() =>
                  emitTextRef({
                    kind: 'sanhe',
                    id: `sanhe-${group.branches.join('')}`,
                    label: `${group.branches.join('')}三合${group.element}局`
                  })
                }
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                  isGroupActive
                    ? 'border-accent-primary bg-accent-primary-soft text-accent-primary'
                    : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:border-border-strong'
                )}
              >
                <span>
                  {group.branches.join('')}合{group.element}
                  {group.liuqin ? `（${group.liuqin}）` : ''}
                </span>
                <span className="text-[10px] text-ink-muted">{group.type}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* 梅花专属底部：本/互/变三段体用生克条 */}
      {school === 'meihua' && meihua?.stages && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
          <span className="text-xs font-medium text-ink-muted">三段体用</span>
          {meihua.stages.start && (
            <button
              type="button"
              onClick={() =>
                emitTextRef({
                  kind: 'tiyong',
                  id: 'meihua-stage-start',
                  label: `起始·${meihua.stages!.start!.relation}`
                })
              }
              className="cursor-pointer"
            >
              <Badge tone={meihua.stages.start.tone ?? 'neutral'}>
                本用：{meihua.stages.start.relation} · {meihua.stages.start.level}
              </Badge>
            </button>
          )}
          {meihua.stages.processLower && (
            <Badge tone={meihua.stages.processLower.tone ?? 'neutral'}>
              下互：{meihua.stages.processLower.relation}
            </Badge>
          )}
          {meihua.stages.processUpper && (
            <Badge tone={meihua.stages.processUpper.tone ?? 'neutral'}>
              上互：{meihua.stages.processUpper.relation}
            </Badge>
          )}
          {meihua.stages.outcome && (
            <button
              type="button"
              onClick={() =>
                emitTextRef({
                  kind: 'tiyong',
                  id: 'meihua-stage-outcome',
                  label: `结局·${meihua.stages!.outcome!.relation}`
                })
              }
              className="cursor-pointer"
            >
              <Badge tone={meihua.stages.outcome.tone ?? 'accent'}>
                变用：{meihua.stages.outcome.relation} · {meihua.stages.outcome.level}
              </Badge>
            </button>
          )}
        </div>
      )}

      {/* 周易专属底部：主占经传快捷索引 */}
      {school === 'zhouyi' && zhouyi?.primaryTexts && zhouyi.primaryTexts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
          <span className="text-xs font-medium text-ink-muted">主占经传</span>
          {zhouyi.primaryTexts.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() =>
                emitTextRef({
                  kind: item.sourceType ?? 'guaci',
                  id: item.id,
                  label: item.label,
                  position: item.position ?? undefined,
                  hexagramName: item.hexagramName
                })
              }
              className={cn(
                'rounded-full border px-2.5 py-1 font-serif text-xs transition-colors cursor-pointer',
                activeTextRefId === item.id
                  ? 'border-accent-primary bg-accent-primary-soft text-accent-primary'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:border-border-strong hover:text-ink-primary'
              )}
            >
              {item.role}：{item.label}
            </button>
          ))}
        </div>
      )}

      {/* 流派专属色标图例条（严格流派隔离） */}
      <div
        data-testid="hexagram-legend"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-subtle pt-2.5 text-[11px] text-ink-muted"
      >
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-accent-primary" />
          <span>{school === 'liuyao' ? '动变' : '变爻'}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-accent-secondary" />
          <span>
            {school === 'liuyao'
              ? '世应联动'
              : school === 'meihua'
                ? '上下经卦同气'
                : '相应爻位'}
          </span>
        </span>
        {school === 'liuyao' && (
          <>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-accent-jade" />
              <span>三合局</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-accent-ochre" />
              <span>伏神</span>
            </span>
          </>
        )}
        {school === 'zhouyi' && (
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-accent-jade" />
            <span>焦爻</span>
          </span>
        )}
        <span className="ml-auto hidden sm:inline text-[10px]">方向键 ↑↓ 切爻</span>
      </div>
    </section>
  );
});
