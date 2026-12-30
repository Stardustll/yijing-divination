import type { VerificationRecord } from '@yijing/contracts';
import type { ChartResult, LiuyaoLine } from '@yijing/core';
import { OUTCOME_META, SCHOOL_LABELS } from './labels';

/** 主题盘面卡片导出色彩令牌快照（由当前 `document.documentElement` 计算样式读取）。 */
export interface ChartCardThemePalette {
  canvas: string;
  panel: string;
  elevated?: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted?: string;
  accentPrimary: string;
  accentPrimarySoft?: string;
  accentSecondary?: string;
  accentSecondarySoft?: string;
  accentJade?: string;
  accentOchre?: string;
  borderSubtle?: string;
  borderStrong: string;
  fontSerif?: string;
  fontSans?: string;
  fontMono?: string;
}

/** 排盘分享图规格：精简横卡（760×460）或完整竖版排盘长图（820×自适应）。 */
export type ChartShareCardLayout = 'compact' | 'full';

/** 排盘分享图扩展生成选项。 */
export interface ChartShareCardOptions {
  /** 版式规格，默认 `compact` 以保持历史调用兼容。 */
  layout?: ChartShareCardLayout;
  /** 是否附带最近一轮 AI 解卦摘要。 */
  includeAiSummary?: boolean;
  /** 最近一轮 AI 解卦原文（自动清洗 Markdown 并做 XML 转义）。 */
  aiSummaryText?: string;
  /** 是否在存在验卦结论时展示验卦印章，默认 `true`。 */
  includeVerification?: boolean;
}

interface ResolvedPalette {
  canvas: string;
  panel: string;
  elevated: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  accentPrimary: string;
  accentPrimarySoft: string;
  accentSecondary: string;
  accentSecondarySoft: string;
  accentJade: string;
  accentOchre: string;
  borderSubtle: string;
  borderStrong: string;
  fontSerif: string;
  fontSans: string;
  fontMono: string;
}

const DEFAULT_FONT_SERIF =
  '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif';
const DEFAULT_FONT_SANS =
  '"Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, sans-serif';
const DEFAULT_FONT_MONO = '"JetBrains Mono", "Cascadia Mono", Consolas, monospace';

const COMPACT_WIDTH = 760;
const COMPACT_HEIGHT = 460;
const FULL_WIDTH = 820;

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function resolvePalette(palette: ChartCardThemePalette): ResolvedPalette {
  return {
    canvas: palette.canvas,
    panel: palette.panel,
    elevated: palette.elevated || palette.canvas,
    inkPrimary: palette.inkPrimary,
    inkSecondary: palette.inkSecondary,
    inkMuted: palette.inkMuted || palette.inkSecondary,
    accentPrimary: palette.accentPrimary,
    accentPrimarySoft: palette.accentPrimarySoft || palette.elevated || palette.canvas,
    accentSecondary: palette.accentSecondary || palette.inkSecondary,
    accentSecondarySoft: palette.accentSecondarySoft || palette.elevated || palette.canvas,
    accentJade: palette.accentJade || palette.accentSecondary || palette.inkSecondary,
    accentOchre: palette.accentOchre || palette.accentPrimary,
    borderSubtle: palette.borderSubtle || palette.borderStrong,
    borderStrong: palette.borderStrong,
    fontSerif: palette.fontSerif || DEFAULT_FONT_SERIF,
    fontSans: palette.fontSans || DEFAULT_FONT_SANS,
    fontMono: palette.fontMono || DEFAULT_FONT_MONO
  };
}

/**
 * 将 AI 解卦 Markdown 清洗为适合 SVG 卡片排版的纯文本摘要。
 */
function stripMarkdownToPlainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__|\*|_)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 按视觉等宽字符数折行（中文计 1 单位，ASCII/半角计 0.56 单位），防止中英文混排越界。
 */
function wrapTextByUnits(text: string, maxUnits: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const lines: string[] = [];
  let current = '';
  let units = 0;
  let truncated = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    const chUnits = ch.charCodeAt(0) > 0x7f ? 1 : 0.56;
    if (units + chUnits > maxUnits && current) {
      if (lines.length === maxLines - 1) {
        truncated = true;
        break;
      }
      lines.push(current.trimEnd());
      current = ch === ' ' ? '' : ch;
      units = ch === ' ' ? 0 : chUnits;
    } else {
      current += ch;
      units += chUnits;
    }
  }
  if (current.trim() && lines.length < maxLines) {
    lines.push(current.trimEnd());
  }
  if (truncated && lines.length > 0) {
    const last = lines[lines.length - 1]!;
    lines[lines.length - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
  }
  return lines;
}

/**
 * 估算短标签在 SVG 中的近似像素宽度（用于徽章胶囊排版与防碰撞）。
 */
function estimateTextPx(text: string, fontSize: number): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    units += text.charCodeAt(0) > 0x7f ? 1 : 0.56;
  }
  return Math.ceil(units * fontSize);
}

/**
 * 解析 SVG 根节点声明的逻辑宽高，供导出弹窗展示目标高清像素尺寸。
 *
 * @param svgText SVG 字符串
 * @returns 逻辑宽度与高度
 */
export function readSvgDimensions(svgText: string): { width: number; height: number } {
  const openTag = svgText.match(/<svg\b[^>]*>/i)?.[0] ?? '';
  const widthMatch = openTag.match(/\bwidth="([\d.]+)"/i);
  const heightMatch = openTag.match(/\bheight="([\d.]+)"/i);
  return {
    width: widthMatch ? Number(widthMatch[1]) : COMPACT_WIDTH,
    height: heightMatch ? Number(heightMatch[1]) : COMPACT_HEIGHT
  };
}

/**
 * 计算当前运行环境默认导出倍率（至少 3x 超清分辨率）。
 *
 * @returns 目标像素倍率
 */
export function getDefaultExportScale(): number {
  const dpr =
    typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
      ? window.devicePixelRatio
      : 2;
  return Math.max(3, Math.ceil(dpr || 2));
}

/**
 * 从当前激活主题的 CSS 自定义属性读取卡片配色与字体令牌。
 *
 * @returns 主题语义色彩与字体快照
 */
export function readActiveThemeCardPalette(): ChartCardThemePalette {
  const style =
    typeof document !== 'undefined' && typeof getComputedStyle === 'function'
      ? getComputedStyle(document.documentElement)
      : null;
  const pick = (primary: string, fallback: string, hardFallback: string) =>
    style?.getPropertyValue(primary).trim() ||
    style?.getPropertyValue(fallback).trim() ||
    hardFallback;
  return {
    canvas: pick('--surface-canvas', '--color-surface-canvas', 'Canvas'),
    panel: pick('--surface-panel', '--color-surface-panel', 'Canvas'),
    elevated: pick('--surface-elevated', '--color-surface-elevated', 'Canvas'),
    inkPrimary: pick('--ink-primary', '--color-ink-primary', 'CanvasText'),
    inkSecondary: pick('--ink-secondary', '--color-ink-secondary', 'GrayText'),
    inkMuted: pick('--ink-muted', '--color-ink-muted', 'GrayText'),
    accentPrimary: pick('--accent-primary', '--color-accent-primary', 'Highlight'),
    accentPrimarySoft: pick('--accent-primary-soft', '--color-accent-primary-soft', 'Canvas'),
    accentSecondary: pick('--accent-secondary', '--color-accent-secondary', 'CanvasText'),
    accentSecondarySoft: pick('--accent-secondary-soft', '--color-accent-secondary-soft', 'Canvas'),
    accentJade: pick('--accent-jade', '--color-accent-jade', 'CanvasText'),
    accentOchre: pick('--accent-ochre', '--color-accent-ochre', 'CanvasText'),
    borderSubtle: pick('--border-subtle', '--color-border-subtle', 'GrayText'),
    borderStrong: pick('--border-strong', '--color-border-strong', 'GrayText'),
    fontSerif: pick('--font-family-serif', '--font-serif', DEFAULT_FONT_SERIF),
    fontSans: pick('--font-family-sans', '--font-sans', DEFAULT_FONT_SANS),
    fontMono: pick('--font-family-mono', '--font-mono', DEFAULT_FONT_MONO)
  };
}

function buildHexagramLinesSvg(
  binary: string,
  startX: number,
  startY: number,
  color: string,
  lineWidth = 84,
  barHeight = 7,
  rowGap = 14
): string {
  const halfWidth = (lineWidth - 10) / 2;
  const bits = binary.padEnd(6, '1').slice(0, 6).split('').reverse();
  return bits
    .map((bit, idx) => {
      const y = startY + idx * rowGap;
      if (bit === '1') {
        return `<rect x="${startX}" y="${y}" width="${lineWidth}" height="${barHeight}" rx="1.5" fill="${escapeXml(color)}" />`;
      }
      return (
        `<rect x="${startX}" y="${y}" width="${halfWidth}" height="${barHeight}" rx="1.5" fill="${escapeXml(color)}" />` +
        `<rect x="${startX + halfWidth + 10}" y="${y}" width="${halfWidth}" height="${barHeight}" rx="1.5" fill="${escapeXml(color)}" />`
      );
    })
    .join('');
}

function buildSingleYaoSvg(
  bit: '0' | '1',
  x: number,
  y: number,
  width: number,
  height: number,
  color: string
): string {
  const safeColor = escapeXml(color);
  if (bit === '1') {
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="1.4" fill="${safeColor}" />`;
  }
  const gap = Math.max(6, Math.round(width * 0.16));
  const seg = (width - gap) / 2;
  return (
    `<rect x="${x}" y="${y}" width="${seg}" height="${height}" rx="1.4" fill="${safeColor}" />` +
    `<rect x="${x + seg + gap}" y="${y}" width="${seg}" height="${height}" rx="1.4" fill="${safeColor}" />`
  );
}

/**
 * 过滤六爻重复伏神徽章（当存在独立伏神标注时不再重复渲染同类徽章），保留全部其他规则徽章。
 */
function resolveExportLiuyaoTags(line: LiuyaoLine): Array<{ label: string; kind: 'fushen' | 'danger' | 'good' | 'warn' | 'info' | 'neutral' }> {
  const tags: Array<{ label: string; kind: 'fushen' | 'danger' | 'good' | 'warn' | 'info' | 'neutral' }> = [];
  if (line.fushen) {
    tags.push({
      label: `伏${line.fushen.liuqin}${line.fushen.branch}${line.fushen.element}`,
      kind: 'fushen'
    });
  }
  const fushenPrefix = line.fushen ? `伏${line.fushen.liuqin}${line.fushen.branch}` : null;
  for (const badge of line.badges) {
    if (line.fushen) {
      if (badge.code === 'fushen' || badge.code.startsWith('fushen_')) continue;
      if (fushenPrefix && badge.label.startsWith(fushenPrefix)) continue;
    }
    const kind =
      badge.tone === 'danger' || badge.tone === 'accent'
        ? 'danger'
        : badge.tone === 'good'
          ? 'good'
          : badge.tone === 'warn'
            ? 'warn'
            : badge.tone === 'info'
              ? 'info'
              : 'neutral';
    tags.push({ label: badge.label, kind });
  }
  return tags;
}

function resolveTagColors(
  kind: 'fushen' | 'danger' | 'good' | 'warn' | 'info' | 'neutral',
  p: ResolvedPalette
): { bg: string; fg: string; border: string } {
  if (kind === 'danger') {
    return { bg: p.accentPrimarySoft, fg: p.accentPrimary, border: p.accentPrimary };
  }
  if (kind === 'good') {
    return { bg: p.elevated, fg: p.accentJade, border: p.accentJade };
  }
  if (kind === 'fushen' || kind === 'warn') {
    return { bg: p.elevated, fg: p.accentOchre, border: p.accentOchre };
  }
  if (kind === 'info') {
    return { bg: p.accentSecondarySoft, fg: p.accentSecondary, border: p.accentSecondary };
  }
  return { bg: p.elevated, fg: p.inkSecondary, border: p.borderSubtle };
}

/**
 * 构建精简横卡（760×460）SVG 字符串。
 */
function buildCompactCardSvg(
  chart: ChartResult,
  verification: VerificationRecord | null | undefined,
  p: ResolvedPalette,
  includeVerification: boolean,
  cleanAiSummary: string | null
): string {
  const fontSerif = escapeXml(p.fontSerif);
  const fontSans = escapeXml(p.fontSans);
  const fontMono = escapeXml(p.fontMono);
  const schoolLabel = SCHOOL_LABELS[chart.mode];
  const ben = chart.hexagrams.ben;
  const bian = chart.hexagrams.bian;
  const pillars = chart.calendar.pillars;
  const ganzhiLine = `${pillars.year.ganzhi}年 · ${pillars.month.ganzhi}月 · ${pillars.day.ganzhi}日 · ${pillars.hour.ganzhi}时`;
  const diagnosisSummary =
    chart.mode === 'liuyao' && chart.liuyao
      ? chart.liuyao.diagnosis.summary
      : chart.mode === 'meihua' && chart.meihua
        ? chart.meihua.diagnosis.summary
        : (chart.zhouyi?.diagnosis.summary ?? '');
  const rightTitle = cleanAiSummary ? 'AI 解卦摘要' : '核心理法摘要';
  const summarySource = cleanAiSummary || diagnosisSummary || '点击工作台查看完整经传与理法证据链。';
  const questionLines = wrapTextByUnits(chart.question || '（未填具体占问）', 31, 2);
  const summaryLines = wrapTextByUnits(summarySource, bian ? 24 : 31, 5);
  const outcomeLabel =
    includeVerification && verification && verification.outcome !== 'pending'
      ? OUTCOME_META[verification.outcome].label
      : null;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${COMPACT_WIDTH}" height="${COMPACT_HEIGHT}" viewBox="0 0 ${COMPACT_WIDTH} ${COMPACT_HEIGHT}">
  <rect x="0" y="0" width="${COMPACT_WIDTH}" height="${COMPACT_HEIGHT}" rx="20" fill="${escapeXml(p.canvas)}" />
  <rect x="20" y="20" width="${COMPACT_WIDTH - 40}" height="${COMPACT_HEIGHT - 40}" rx="14" fill="${escapeXml(p.panel)}" stroke="${escapeXml(p.borderStrong)}" stroke-width="1.5" />
  <text x="48" y="64" font-family="${fontSerif}" font-size="22" font-weight="700" fill="${escapeXml(p.inkPrimary)}">易道卷宗 · ${escapeXml(schoolLabel)}</text>
  <text x="${COMPACT_WIDTH - 48}" y="62" text-anchor="end" font-family="${fontMono}" font-size="13" fill="${escapeXml(p.inkSecondary)}">${escapeXml(chart.chartId)}</text>
  <text x="48" y="92" font-family="${fontSans}" font-size="13" fill="${escapeXml(p.inkSecondary)}">${escapeXml(ganzhiLine)} ｜ 门类：${escapeXml(chart.category.name)}</text>
  ${
    outcomeLabel
      ? `<rect x="${COMPACT_WIDTH - 148}" y="76" width="100" height="24" rx="12" fill="${escapeXml(p.accentPrimary)}" />` +
        `<text x="${COMPACT_WIDTH - 98}" y="92" text-anchor="middle" font-family="${fontSans}" font-size="12" font-weight="600" fill="${escapeXml(p.panel)}">${escapeXml(outcomeLabel)}</text>`
      : ''
  }
  <line x1="48" y1="112" x2="${COMPACT_WIDTH - 48}" y2="112" stroke="${escapeXml(p.borderStrong)}" stroke-width="1" stroke-opacity="0.5" />
  ${questionLines
    .map(
      (line, idx) =>
        `<text x="48" y="${142 + idx * 24}" font-family="${fontSerif}" font-size="17" font-weight="600" fill="${escapeXml(p.inkPrimary)}">${escapeXml(line)}</text>`
    )
    .join('\n  ')}
  <g>
    <text x="48" y="210" font-family="${fontSerif}" font-size="14" font-weight="600" fill="${escapeXml(p.accentPrimary)}">本卦 · ${escapeXml(ben.fullName)}</text>
    ${buildHexagramLinesSvg(ben.binary, 48, 224, p.inkPrimary)}
  </g>
  ${
    bian
      ? `<g>
    <text x="176" y="210" font-family="${fontSerif}" font-size="14" font-weight="600" fill="${escapeXml(p.accentPrimary)}">变卦 · ${escapeXml(bian.fullName)}</text>
    ${buildHexagramLinesSvg(bian.binary, 176, 224, p.accentPrimary)}
  </g>`
      : ''
  }
  <g>
    <text x="${bian ? 310 : 184}" y="210" font-family="${fontSans}" font-size="13" font-weight="600" fill="${escapeXml(p.inkSecondary)}">${escapeXml(rightTitle)}</text>
    ${summaryLines
      .map(
        (line, idx) =>
          `<text x="${bian ? 310 : 184}" y="${236 + idx * 22}" font-family="${fontSans}" font-size="13" fill="${escapeXml(p.inkPrimary)}">${escapeXml(line)}</text>`
      )
      .join('\n    ')}
  </g>
  <line x1="48" y1="382" x2="${COMPACT_WIDTH - 48}" y2="382" stroke="${escapeXml(p.borderStrong)}" stroke-width="1" stroke-opacity="0.4" />
  <text x="48" y="410" font-family="${fontSans}" font-size="12" fill="${escapeXml(p.inkSecondary)}">易道卷宗 · 正统三派理法隔离排盘</text>
  <text x="${COMPACT_WIDTH - 48}" y="410" text-anchor="end" font-family="${fontMono}" font-size="12" fill="${escapeXml(p.inkSecondary)}">${escapeXml(chart.createdAt.slice(0, 10))}</text>
</svg>`;
}

/**
 * 构建完整竖版三派隔离排盘长图（逻辑宽 820px，高度随内容自适应，3x 输出宽 2460px）。
 */
function buildFullCardSvg(
  chart: ChartResult,
  verification: VerificationRecord | null | undefined,
  p: ResolvedPalette,
  includeVerification: boolean,
  cleanAiSummary: string | null
): string {
  const fontSerif = escapeXml(p.fontSerif);
  const fontSans = escapeXml(p.fontSans);
  const fontMono = escapeXml(p.fontMono);
  const schoolLabel = SCHOOL_LABELS[chart.mode];
  const ben = chart.hexagrams.ben;
  const bian = chart.hexagrams.bian;
  const hu = chart.hexagrams.hu;
  const pillars = chart.calendar.pillars;
  const left = 52;
  const right = FULL_WIDTH - 52;
  const contentW = right - left;
  const fragments: string[] = [];

  const ganzhiLine = `${pillars.year.ganzhi}年 ${pillars.month.ganzhi}月 ${pillars.day.ganzhi}日 ${pillars.hour.ganzhi}时 ｜ 节气：${chart.calendar.solarTerm.current} ｜ 门类：${chart.category.name}`;
  const outcomeLabel =
    includeVerification && verification && verification.outcome !== 'pending'
      ? OUTCOME_META[verification.outcome].label
      : null;

  let y = 52;
  fragments.push(
    `<text x="${left}" y="${y + 18}" font-family="${fontSerif}" font-size="24" font-weight="700" fill="${escapeXml(p.inkPrimary)}">易道卷宗 · ${escapeXml(schoolLabel)}</text>`
  );
  fragments.push(
    `<text x="${right}" y="${y + 15}" text-anchor="end" font-family="${fontMono}" font-size="12" fill="${escapeXml(p.inkMuted)}">${escapeXml(chart.chartId)}</text>`
  );
  y += 38;

  fragments.push(
    `<text x="${left}" y="${y + 10}" font-family="${fontSans}" font-size="12" fill="${escapeXml(p.inkSecondary)}">${escapeXml(ganzhiLine)}</text>`
  );
  if (outcomeLabel) {
    const pillW = Math.max(82, estimateTextPx(outcomeLabel, 11) + 24);
    fragments.push(
      `<rect x="${right - pillW}" y="${y - 4}" width="${pillW}" height="22" rx="11" fill="${escapeXml(p.accentPrimary)}" />` +
        `<text x="${right - pillW / 2}" y="${y + 11}" text-anchor="middle" font-family="${fontSans}" font-size="11" font-weight="600" fill="${escapeXml(p.panel)}">${escapeXml(outcomeLabel)}</text>`
    );
  }
  y += 22;

  // 历法隔离状态条：仅六爻展示旬空与月破，梅花/周易仅展示季节旺令
  const calendarTag =
    chart.mode === 'liuyao'
      ? `旬空：${chart.calendar.xunkong.join('')} ｜ 月破：${chart.calendar.yuepo}`
      : `${chart.calendar.seasonalStrength.season}令 · ${chart.calendar.seasonalStrength.旺}旺`;
  fragments.push(
    `<text x="${left}" y="${y + 10}" font-family="${fontSans}" font-size="11.5" fill="${escapeXml(chart.mode === 'liuyao' ? p.accentOchre : p.accentSecondary)}">${escapeXml(calendarTag)}</text>`
  );
  y += 22;

  fragments.push(
    `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="${escapeXml(p.borderSubtle)}" stroke-width="1" />`
  );
  y += 18;

  // 占问标题
  const questionLines = wrapTextByUnits(chart.question || '（未填具体占问）', 36, 3);
  for (const qLine of questionLines) {
    fragments.push(
      `<text x="${left}" y="${y + 15}" font-family="${fontSerif}" font-size="17" font-weight="600" fill="${escapeXml(p.inkPrimary)}">${escapeXml(qLine)}</text>`
    );
    y += 24;
  }
  y += 8;

  // 卦名标题条
  const headline = bian
    ? `${ben.unicode} ${ben.fullName}  之  ${bian.unicode} ${bian.fullName}`
    : `${ben.unicode} ${ben.fullName}`;
  fragments.push(
    `<rect x="${left}" y="${y}" width="${contentW}" height="52" rx="10" fill="${escapeXml(p.elevated)}" stroke="${escapeXml(p.borderSubtle)}" stroke-width="1" />`
  );
  fragments.push(
    `<text x="${left + 16}" y="${y + 24}" font-family="${fontSerif}" font-size="17" font-weight="700" fill="${escapeXml(p.inkPrimary)}">${escapeXml(headline)}</text>`
  );
  if (chart.mode === 'liuyao' && chart.liuyao) {
    const ly = chart.liuyao;
    const extraTags = [
      ly.patterns.isLiuchong ? '六冲卦' : '',
      ly.patterns.isLiuhe ? '六合卦' : '',
      bian?.isLiuchong ? '变六冲' : '',
      bian?.isLiuhe ? '变六合' : '',
      !bian ? '六静卦' : ''
    ]
      .filter(Boolean)
      .join(' · ');
    const sub = `${ly.palace}宫·${ly.palaceElement}·${ly.palaceRank}${extraTags ? ` ｜ ${extraTags}` : ''} ｜ 互卦：${hu.fullName}`;
    fragments.push(
      `<text x="${left + 16}" y="${y + 42}" font-family="${fontSans}" font-size="11.5" fill="${escapeXml(p.inkSecondary)}">${escapeXml(sub)}</text>`
    );
  } else if (chart.mode === 'meihua' && chart.meihua) {
    const mh = chart.meihua;
    const sub = `${mh.tiPosition === 'upper' ? '上体下用' : '下体上用'} ｜ 体卦：${mh.tiTrigram.name}${mh.tiTrigram.symbol}（${mh.tiTrigram.element}·${mh.seasonalQi.tiStrength}）${mh.huFromChanged ? ' ｜ 乾坤无互·互其变卦' : ''}`;
    fragments.push(
      `<text x="${left + 16}" y="${y + 42}" font-family="${fontSans}" font-size="11.5" fill="${escapeXml(p.inkSecondary)}">${escapeXml(sub)}</text>`
    );
  } else if (chart.zhouyi) {
    fragments.push(
      `<text x="${left + 16}" y="${y + 42}" font-family="${fontSans}" font-size="11.5" fill="${escapeXml(p.accentSecondary)}">${escapeXml(chart.zhouyi.ruleName)}</text>`
    );
  }
  y += 66;

  // 三派隔离主体盘面
  if (chart.mode === 'liuyao' && chart.liuyao) {
    const ly = chart.liuyao;
    const colLabel = left + 10;
    const colLiushen = left + 52;
    const colNajia = left + 98;
    const colShiYing = left + 190;
    const colBen = left + 226;
    const colBian = left + 318;
    const colChanged = left + 388;
    const colStrength = bian ? left + 478 : left + 322;
    const colTagsStart = bian ? left + 516 : left + 360;
    const maxTagW = right - 10 - colTagsStart;

    // 列标尺
    fragments.push(
      `<text x="${colLabel}" y="${y + 11}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">爻位</text>` +
        `<text x="${colLiushen}" y="${y + 11}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">六神</text>` +
        `<text x="${colNajia}" y="${y + 11}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">六亲纳甲</text>` +
        `<text x="${colShiYing + 11}" y="${y + 11}" text-anchor="middle" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">世应</text>` +
        `<text x="${colBen}" y="${y + 11}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">本卦</text>` +
        (bian
          ? `<text x="${colBian}" y="${y + 11}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">变卦</text>` +
            `<text x="${colChanged}" y="${y + 11}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">变爻</text>`
          : '') +
        `<text x="${colStrength + 11}" y="${y + 11}" text-anchor="middle" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">旺衰</text>` +
        `<text x="${right - 10}" y="${y + 11}" text-anchor="end" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">标注</text>`
    );
    y += 18;
    fragments.push(
      `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="${escapeXml(p.borderSubtle)}" stroke-width="1" />`
    );
    y += 6;

    const visualLines = [...ly.lines].sort((a, b) => b.position - a.position);
    for (const line of visualLines) {
      const tags = resolveExportLiuyaoTags(line);
      const tagLines: Array<Array<{ label: string; kind: 'fushen' | 'danger' | 'good' | 'warn' | 'info' | 'neutral'; w: number }>> = [];
      let curRow: Array<{ label: string; kind: 'fushen' | 'danger' | 'good' | 'warn' | 'info' | 'neutral'; w: number }> = [];
      let curW = 0;
      for (const tag of tags) {
        const w = estimateTextPx(tag.label, 10) + 12;
        if (curRow.length > 0 && curW + 4 + w > maxTagW) {
          tagLines.push(curRow);
          curRow = [{ ...tag, w }];
          curW = w;
        } else {
          curRow.push({ ...tag, w });
          curW += (curRow.length > 1 ? 4 : 0) + w;
        }
      }
      if (curRow.length > 0) tagLines.push(curRow);

      const rowH = tagLines.length > 1 ? 16 + tagLines.length * 20 : 36;
      if (line.isMoving) {
        fragments.push(
          `<rect x="${left}" y="${y}" width="${contentW}" height="${rowH}" rx="7" fill="${escapeXml(p.accentPrimarySoft)}" />` +
            `<rect x="${left}" y="${y + 4}" width="3" height="${rowH - 8}" rx="1.5" fill="${escapeXml(p.accentPrimary)}" />`
        );
      } else if (line.isShi) {
        fragments.push(
          `<rect x="${left}" y="${y}" width="${contentW}" height="${rowH}" rx="7" fill="${escapeXml(p.elevated)}" />`
        );
      }

      const midY = y + (tagLines.length > 1 ? 18 : rowH / 2);
      const textY = midY + 4;
      fragments.push(
        `<text x="${colLabel}" y="${textY}" font-family="${fontSerif}" font-size="12" font-weight="600" fill="${escapeXml(p.inkMuted)}">${escapeXml(line.label)}</text>` +
          `<text x="${colLiushen}" y="${textY}" font-family="${fontSans}" font-size="12" fill="${escapeXml(p.inkSecondary)}">${escapeXml(line.liushen)}</text>` +
          `<text x="${colNajia}" y="${textY}" font-family="${fontSerif}" font-size="12" font-weight="600" fill="${escapeXml(p.inkPrimary)}">${escapeXml(`${line.liuqin}${line.ganzhi}${line.element}`)}</text>`
      );

      if (line.isShi || line.isYing) {
        const isShi = line.isShi;
        const badgeColor = isShi ? p.accentPrimary : p.accentSecondary;
        const badgeBg = isShi ? p.accentPrimarySoft : p.accentSecondarySoft;
        fragments.push(
          `<rect x="${colShiYing}" y="${midY - 10}" width="22" height="20" rx="5" fill="${escapeXml(badgeBg)}" stroke="${escapeXml(badgeColor)}" stroke-width="1" />` +
            `<text x="${colShiYing + 11}" y="${midY + 4}" text-anchor="middle" font-family="${fontSerif}" font-size="11" font-weight="700" fill="${escapeXml(badgeColor)}">${isShi ? '世' : '应'}</text>`
        );
      }

      fragments.push(
        buildSingleYaoSvg(
          line.bit,
          colBen,
          midY - 3.5,
          56,
          7,
          line.isMoving ? p.accentPrimary : p.inkPrimary
        )
      );
      if (line.isMoving) {
        const moveSymbol = line.value === 9 || line.bit === '1' ? '○' : '✕';
        fragments.push(
          `<text x="${colBen + 66}" y="${midY + 4}" text-anchor="middle" font-family="${fontSerif}" font-size="12" font-weight="700" fill="${escapeXml(p.accentPrimary)}">${moveSymbol}</text>`
        );
      }

      if (bian) {
        const changedBit = (line.changed?.bit ?? bian.binary[line.position - 1] ?? line.bit) as '0' | '1';
        if (line.isMoving) {
          fragments.push(
            `<path d="M${colBian - 18} ${midY} H${colBian - 7} M${colBian - 10} ${midY - 3} L${colBian - 6} ${midY} L${colBian - 10} ${midY + 3}" fill="none" stroke="${escapeXml(p.accentPrimary)}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />`
          );
        } else {
          fragments.push(
            `<circle cx="${colBian - 12}" cy="${midY}" r="1.4" fill="${escapeXml(p.borderStrong)}" />`
          );
        }
        fragments.push(
          buildSingleYaoSvg(
            changedBit,
            colBian,
            midY - 3.5,
            52,
            7,
            line.isMoving ? p.inkPrimary : p.borderStrong
          )
        );
        if (line.changed) {
          fragments.push(
            `<text x="${colChanged}" y="${textY}" font-family="${fontSerif}" font-size="12" font-weight="${line.isMoving ? '600' : '400'}" fill="${escapeXml(line.isMoving ? p.inkPrimary : p.inkMuted)}">${escapeXml(`${line.changed.liuqin}${line.changed.ganzhi}${line.changed.element}`)}</text>`
          );
        }
      }

      const strong = line.monthStrength === '旺' || line.monthStrength === '相';
      fragments.push(
        `<rect x="${colStrength}" y="${midY - 10}" width="22" height="20" rx="5" fill="${escapeXml(p.elevated)}" stroke="${escapeXml(strong ? p.accentJade : p.borderSubtle)}" stroke-width="1" />` +
          `<text x="${colStrength + 11}" y="${midY + 4}" text-anchor="middle" font-family="${fontSans}" font-size="10.5" font-weight="600" fill="${escapeXml(strong ? p.accentJade : p.inkMuted)}">${escapeXml(line.monthStrength)}</text>`
      );

      tagLines.forEach((rowTags, rowIdx) => {
        let cursorX = right - 10;
        const rowY = midY + rowIdx * 20;
        for (let t = rowTags.length - 1; t >= 0; t -= 1) {
          const item = rowTags[t]!;
          const c = resolveTagColors(item.kind, p);
          cursorX -= item.w;
          fragments.push(
            `<rect x="${cursorX}" y="${rowY - 9}" width="${item.w}" height="18" rx="9" fill="${escapeXml(c.bg)}" stroke="${escapeXml(c.border)}" stroke-width="0.9" />` +
              `<text x="${cursorX + item.w / 2}" y="${rowY + 3.5}" text-anchor="middle" font-family="${fontSans}" font-size="10" font-weight="500" fill="${escapeXml(c.fg)}">${escapeXml(item.label)}</text>`
          );
          cursorX -= 4;
        }
      });

      y += rowH + 5;
    }

    // 互卦与三合局底条
    y += 6;
    const panelH = ly.sanhe.length > 0 ? 58 : 50;
    fragments.push(
      `<rect x="${left}" y="${y}" width="${contentW}" height="${panelH}" rx="9" fill="${escapeXml(p.elevated)}" stroke="${escapeXml(p.borderSubtle)}" stroke-width="1" />`
    );
    fragments.push(buildHexagramLinesSvg(hu.binary, left + 14, y + 10, p.inkSecondary, 34, 3, 5.2));
    fragments.push(
      `<text x="${left + 60}" y="${y + 22}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">互卦</text>` +
        `<text x="${left + 60}" y="${y + 39}" font-family="${fontSerif}" font-size="13" font-weight="600" fill="${escapeXml(p.inkPrimary)}">${escapeXml(`${hu.unicode} ${hu.fullName}`)}</text>`
    );
    if (ly.sanhe.length > 0) {
      const sanheText = ly.sanhe
        .map((g) => `${g.branches.join('')}合${g.element}（${g.liuqin}·${g.type}）`)
        .join('  ｜  ');
      fragments.push(
        `<text x="${left + 210}" y="${y + 22}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">三合局</text>` +
          `<text x="${left + 210}" y="${y + 39}" font-family="${fontSans}" font-size="12" font-weight="500" fill="${escapeXml(p.accentJade)}">${escapeXml(sanheText)}</text>`
      );
    }
    y += panelH + 16;
  } else if (chart.mode === 'meihua' && chart.meihua) {
    const mh = chart.meihua;
    const cards: Array<{ title: string; subtitle: string; binary: string; accent: boolean; upperTag?: string; lowerTag?: string }> = [
      {
        title: `本卦 · ${ben.fullName}`,
        subtitle: `${ben.upperTrigram}上 ${ben.lowerTrigram}下`,
        binary: ben.binary,
        accent: false,
        upperTag: mh.tiPosition === 'upper' ? '体' : '用',
        lowerTag: mh.tiPosition === 'lower' ? '体' : '用'
      },
      {
        title: `互卦 · ${hu.fullName}`,
        subtitle: mh.huFromChanged
          ? `取变卦 · ${mh.huUpperTrigram.name}(${mh.huUpperTrigram.element})/${mh.huLowerTrigram.name}(${mh.huLowerTrigram.element})`
          : `${mh.huUpperTrigram.name}(${mh.huUpperTrigram.element})/${mh.huLowerTrigram.name}(${mh.huLowerTrigram.element})`,
        binary: hu.binary,
        accent: false
      }
    ];
    if (bian) {
      cards.push({
        title: `变卦 · ${bian.fullName}`,
        subtitle: `动在第 ${mh.movingLine ?? '—'} 爻`,
        binary: bian.binary,
        accent: true
      });
    }
    const cardGap = 14;
    const cardW = (contentW - cardGap * (cards.length - 1)) / cards.length;
    const cardH = 142;
    cards.forEach((card, idx) => {
      const cx = left + idx * (cardW + cardGap);
      fragments.push(
        `<rect x="${cx}" y="${y}" width="${cardW}" height="${cardH}" rx="10" fill="${escapeXml(p.elevated)}" stroke="${escapeXml(card.accent ? p.accentPrimary : p.borderSubtle)}" stroke-width="1" />` +
          `<text x="${cx + 14}" y="${y + 22}" font-family="${fontSerif}" font-size="13" font-weight="700" fill="${escapeXml(card.accent ? p.accentPrimary : p.inkPrimary)}">${escapeXml(card.title)}</text>` +
          `<text x="${cx + 14}" y="${y + 39}" font-family="${fontSans}" font-size="10.5" fill="${escapeXml(p.inkMuted)}">${escapeXml(card.subtitle)}</text>` +
          buildHexagramLinesSvg(card.binary, cx + 16, y + 54, card.accent ? p.accentPrimary : p.inkPrimary, 92, 6.5, 13)
      );
      if (card.upperTag && card.lowerTag) {
        fragments.push(
          `<text x="${cx + 122}" y="${y + 73}" font-family="${fontSans}" font-size="11" font-weight="600" fill="${escapeXml(card.upperTag === '体' ? p.accentSecondary : p.accentPrimary)}">上${card.upperTag}</text>` +
            `<text x="${cx + 122}" y="${y + 112}" font-family="${fontSans}" font-size="11" font-weight="600" fill="${escapeXml(card.lowerTag === '体' ? p.accentSecondary : p.accentPrimary)}">下${card.lowerTag}</text>`
        );
      }
    });
    y += cardH + 14;

    // 三段体用生克条
    const stageText = [
      `本用：${mh.stages.start.relation}（${mh.stages.start.level}）`,
      `下互：${mh.stages.processLower.relation}`,
      `上互：${mh.stages.processUpper.relation}`,
      `变用：${mh.stages.outcome.relation}（${mh.stages.outcome.level}）`
    ].join('  ｜  ');
    const qiText = `四时气机：体${mh.seasonalQi.tiStrength} · 本用${mh.seasonalQi.benYongStrength} · 变用${mh.seasonalQi.bianYongStrength}`;
    fragments.push(
      `<rect x="${left}" y="${y}" width="${contentW}" height="56" rx="9" fill="${escapeXml(p.accentSecondarySoft)}" stroke="${escapeXml(p.accentSecondary)}" stroke-width="0.9" />` +
        `<text x="${left + 14}" y="${y + 22}" font-family="${fontSans}" font-size="11.5" font-weight="600" fill="${escapeXml(p.accentSecondary)}">三段体用生克</text>` +
        `<text x="${left + 14}" y="${y + 42}" font-family="${fontSans}" font-size="11.5" fill="${escapeXml(p.inkPrimary)}">${escapeXml(stageText)}</text>`
    );
    y += 66;
    fragments.push(
      `<text x="${left}" y="${y + 12}" font-family="${fontSans}" font-size="11.5" fill="${escapeXml(p.inkSecondary)}">${escapeXml(qiText)}</text>`
    );
    y += 28;
  } else if (chart.zhouyi) {
    const zy = chart.zhouyi;
    const focusSet = new Set(zy.primaryTexts.map((item) => item.position).filter((pos): pos is number => pos !== null));
    const quoteLines = wrapTextByUnits(zy.ruleQuote || '', 50, 2);
    const ruleBoxH = 38 + quoteLines.length * 18;
    fragments.push(
      `<rect x="${left}" y="${y}" width="${contentW}" height="${ruleBoxH}" rx="9" fill="${escapeXml(p.accentSecondarySoft)}" stroke="${escapeXml(p.accentSecondary)}" stroke-width="0.9" />` +
        `<text x="${left + 14}" y="${y + 21}" font-family="${fontSerif}" font-size="12.5" font-weight="700" fill="${escapeXml(p.accentSecondary)}">变占法则：${escapeXml(zy.ruleName)}</text>`
    );
    quoteLines.forEach((line, idx) => {
      fragments.push(
        `<text x="${left + 14}" y="${y + 40 + idx * 18}" font-family="${fontSans}" font-size="11" fill="${escapeXml(p.inkSecondary)}">${escapeXml(line)}</text>`
      );
    });
    y += ruleBoxH + 14;

    // 周易六爻位次与当位/得中/正应
    const posMap = new Map(zy.positionAnalysis.map((item) => [item.position, item]));
    const visualSteps = [...chart.casting.steps].sort((a, b) => b.position - a.position);
    for (const step of visualSteps) {
      const hexLine = ben.lines.find((l) => l.position === step.position);
      const posInfo = posMap.get(step.position);
      const isFocus = focusSet.has(step.position);
      const rowH = 32;
      if (isFocus || step.isMoving) {
        fragments.push(
          `<rect x="${left}" y="${y}" width="${contentW}" height="${rowH}" rx="6" fill="${escapeXml(p.accentPrimarySoft)}" />`
        );
      }
      const midY = y + rowH / 2;
      fragments.push(
        `<text x="${left + 12}" y="${midY + 4}" font-family="${fontSerif}" font-size="12" font-weight="600" fill="${escapeXml(p.inkMuted)}">${escapeXml(hexLine?.label ?? `第${step.position}爻`)}</text>` +
          buildSingleYaoSvg(step.bit, left + 70, midY - 3.5, 68, 7, step.isMoving ? p.accentPrimary : p.inkPrimary)
      );
      if (step.isMoving) {
        const moveSymbol = step.value === 9 || step.bit === '1' ? '○' : '✕';
        fragments.push(
          `<text x="${left + 150}" y="${midY + 4}" text-anchor="middle" font-family="${fontSerif}" font-size="12" font-weight="700" fill="${escapeXml(p.accentPrimary)}">${moveSymbol}</text>`
        );
      }
      if (bian) {
        const changedBit = (bian.binary[step.position - 1] ?? step.bit) as '0' | '1';
        fragments.push(
          buildSingleYaoSvg(changedBit, left + 184, midY - 3.5, 58, 7, step.isMoving ? p.inkPrimary : p.borderStrong)
        );
      }
      const traits: string[] = [];
      if (isFocus) traits.push('主占');
      if (posInfo?.dangwei) traits.push('当位');
      if (posInfo?.dezhong) traits.push('得中');
      if (posInfo?.zhengying) traits.push('正应');
      if (traits.length > 0) {
        fragments.push(
          `<text x="${right - 12}" y="${midY + 4}" text-anchor="end" font-family="${fontSans}" font-size="11" font-weight="500" fill="${escapeXml(isFocus ? p.accentPrimary : p.inkSecondary)}">${escapeXml(traits.join(' · '))}</text>`
        );
      }
      y += rowH + 4;
    }

    if (zy.primaryTexts.length > 0) {
      y += 10;
      fragments.push(
        `<text x="${left}" y="${y + 12}" font-family="${fontSerif}" font-size="12.5" font-weight="700" fill="${escapeXml(p.inkPrimary)}">主占经传</text>`
      );
      y += 20;
      for (const entry of zy.primaryTexts.slice(0, 3)) {
        const textLines = wrapTextByUnits(entry.text, 52, 2);
        const boxH = 26 + textLines.length * 18;
        fragments.push(
          `<rect x="${left}" y="${y}" width="${contentW}" height="${boxH}" rx="8" fill="${escapeXml(p.elevated)}" stroke="${escapeXml(p.borderSubtle)}" stroke-width="1" />` +
            `<text x="${left + 12}" y="${y + 18}" font-family="${fontSans}" font-size="11" font-weight="600" fill="${escapeXml(p.accentPrimary)}">${escapeXml(`${entry.role}：${entry.label}`)}</text>`
        );
        textLines.forEach((line, idx) => {
          fragments.push(
            `<text x="${left + 12}" y="${y + 36 + idx * 18}" font-family="${fontSerif}" font-size="12" fill="${escapeXml(p.inkPrimary)}">${escapeXml(line)}</text>`
          );
        });
        y += boxH + 8;
      }
    }
    y += 8;
  }

  // 核心理法摘要块
  const trendText =
    chart.mode === 'liuyao' && chart.liuyao
      ? chart.liuyao.diagnosis.trend
      : chart.mode === 'meihua' && chart.meihua
        ? chart.meihua.diagnosis.trend
        : (chart.zhouyi?.diagnosis.trend ?? '');
  const summaryText =
    chart.mode === 'liuyao' && chart.liuyao
      ? chart.liuyao.diagnosis.summary
      : chart.mode === 'meihua' && chart.meihua
        ? chart.meihua.diagnosis.summary
        : (chart.zhouyi?.diagnosis.summary ?? '');
  const diagLines = wrapTextByUnits(summaryText || '打开工作台查看完整经传与理法证据链。', 54, 5);
  const diagBoxH = 44 + (trendText ? 22 : 0) + diagLines.length * 20;
  fragments.push(
    `<rect x="${left}" y="${y}" width="${contentW}" height="${diagBoxH}" rx="10" fill="${escapeXml(p.elevated)}" stroke="${escapeXml(p.borderSubtle)}" stroke-width="1" />` +
      `<text x="${left + 16}" y="${y + 24}" font-family="${fontSans}" font-size="12" font-weight="700" fill="${escapeXml(p.inkSecondary)}">核心理法摘要</text>`
  );
  let dy = y + 46;
  if (trendText) {
    fragments.push(
      `<text x="${left + 16}" y="${dy}" font-family="${fontSerif}" font-size="13.5" font-weight="700" fill="${escapeXml(p.accentPrimary)}">${escapeXml(trendText)}</text>`
    );
    dy += 22;
  }
  for (const line of diagLines) {
    fragments.push(
      `<text x="${left + 16}" y="${dy}" font-family="${fontSans}" font-size="12" fill="${escapeXml(p.inkPrimary)}">${escapeXml(line)}</text>`
    );
    dy += 20;
  }
  y += diagBoxH + 16;

  // 可选：AI 解卦摘要块
  if (cleanAiSummary) {
    const aiLines = wrapTextByUnits(cleanAiSummary, 54, 10);
    const aiBoxH = 44 + aiLines.length * 20;
    fragments.push(
      `<rect x="${left}" y="${y}" width="${contentW}" height="${aiBoxH}" rx="10" fill="${escapeXml(p.accentSecondarySoft)}" stroke="${escapeXml(p.accentSecondary)}" stroke-width="1" />` +
        `<text x="${left + 16}" y="${y + 24}" font-family="${fontSans}" font-size="12" font-weight="700" fill="${escapeXml(p.accentSecondary)}">AI 解卦摘要</text>`
    );
    aiLines.forEach((line, idx) => {
      fragments.push(
        `<text x="${left + 16}" y="${y + 46 + idx * 20}" font-family="${fontSans}" font-size="12" fill="${escapeXml(p.inkPrimary)}">${escapeXml(line)}</text>`
      );
    });
    y += aiBoxH + 16;
  }

  // 页脚
  fragments.push(
    `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="${escapeXml(p.borderSubtle)}" stroke-width="1" />`
  );
  y += 22;
  fragments.push(
    `<text x="${left}" y="${y}" font-family="${fontSans}" font-size="11.5" fill="${escapeXml(p.inkMuted)}">易道卷宗 · 正统三派理法隔离排盘</text>` +
      `<text x="${right}" y="${y}" text-anchor="end" font-family="${fontMono}" font-size="11.5" fill="${escapeXml(p.inkMuted)}">${escapeXml(chart.createdAt.slice(0, 10))}</text>`
  );

  const totalHeight = Math.ceil(y + 44);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${FULL_WIDTH}" height="${totalHeight}" viewBox="0 0 ${FULL_WIDTH} ${totalHeight}">
  <rect x="0" y="0" width="${FULL_WIDTH}" height="${totalHeight}" rx="22" fill="${escapeXml(p.canvas)}" />
  <rect x="24" y="24" width="${FULL_WIDTH - 48}" height="${totalHeight - 48}" rx="16" fill="${escapeXml(p.panel)}" stroke="${escapeXml(p.borderStrong)}" stroke-width="1.5" />
  ${fragments.join('\n  ')}
</svg>`;
}

/**
 * 生成遵循当前激活主题语义配色的古典卦盘分享图 SVG 文本，支持「精简横卡」与「完整三派隔离排盘长图」双规格。
 *
 * @param chart 排盘结果
 * @param verification 可选验卦复盘记录
 * @param palette 可选显式色彩快照（缺省自动读取当前主题 CSS 变量）
 * @param options 可选双规格与附加块配置
 * @returns 完整 SVG 文档字符串
 */
export function buildChartShareCardSvg(
  chart: ChartResult,
  verification?: VerificationRecord | null,
  palette: ChartCardThemePalette = readActiveThemeCardPalette(),
  options: ChartShareCardOptions = {}
): string {
  const resolved = resolvePalette(palette);
  const layout = options.layout ?? 'compact';
  const includeVerification = options.includeVerification ?? true;
  const cleanAiSummary =
    options.includeAiSummary && options.aiSummaryText?.trim()
      ? stripMarkdownToPlainText(options.aiSummaryText)
      : null;

  if (layout === 'full') {
    return buildFullCardSvg(chart, verification, resolved, includeVerification, cleanAiSummary);
  }
  return buildCompactCardSvg(chart, verification, resolved, includeVerification, cleanAiSummary);
}

/**
 * 将卦盘分享图渲染为高清 PNG Blob（默认至少 3x 倍率，并同步放大 SVG 根尺寸避免 1x 栅格化发虚）。
 * Canvas 不可用时回退返回 null，调用方可使用 SVG 下载。
 *
 * @param svgText 由 `buildChartShareCardSvg` 生成的 SVG 字符串
 * @param scale 可选渲染倍率，缺省按 `Math.max(3, Math.ceil(devicePixelRatio || 2))` 计算
 * @returns PNG Blob 或 null
 */
export async function renderChartCardPngBlob(
  svgText: string,
  scale?: number
): Promise<Blob | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
    return null;
  }
  const targetScale =
    typeof scale === 'number' && Number.isFinite(scale) && scale > 0
      ? scale
      : getDefaultExportScale();

  // 同步缩放 SVG 根 width/height 并保留原 viewBox，保证浏览器直接按目标分辨率栅格化矢量图形
  const openTagMatch = svgText.match(/<svg\b[^>]*>/i);
  const rawOpenTag = openTagMatch?.[0] ?? '';
  const widthMatch = rawOpenTag.match(/\bwidth="([\d.]+)"/i);
  const heightMatch = rawOpenTag.match(/\bheight="([\d.]+)"/i);
  const baseWidth = widthMatch ? Number(widthMatch[1]) : COMPACT_WIDTH;
  const baseHeight = heightMatch ? Number(heightMatch[1]) : COMPACT_HEIGHT;
  const targetWidth = Math.round(baseWidth * targetScale);
  const targetHeight = Math.round(baseHeight * targetScale);

  let scaledSvgText = svgText;
  if (rawOpenTag) {
    let nextOpenTag = widthMatch
      ? rawOpenTag.replace(/\bwidth="[\d.]+"/i, `width="${targetWidth}"`)
      : rawOpenTag.replace(/^<svg\b/i, `<svg width="${targetWidth}"`);
    nextOpenTag = heightMatch
      ? nextOpenTag.replace(/\bheight="[\d.]+"/i, `height="${targetHeight}"`)
      : nextOpenTag.replace(/^<svg\b/i, `<svg height="${targetHeight}"`);
    scaledSvgText = svgText.replace(rawOpenTag, nextOpenTag);
  }

  const svgBlob = new Blob([scaledSvgText], { type: 'image/svg+xml;charset=utf-8' });
  const objectUrl = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('SVG 渲染失败'));
      element.src = objectUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
