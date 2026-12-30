import type { VerificationRecord } from '@yijing/contracts';
import type { ChartResult } from '@yijing/core';
import { OUTCOME_META, SCHOOL_LABELS } from './labels';

/** 主题盘面卡片导出色彩令牌快照（由当前 `document.documentElement` 计算样式读取）。 */
export interface ChartCardThemePalette {
  canvas: string;
  panel: string;
  inkPrimary: string;
  inkSecondary: string;
  accentPrimary: string;
  borderStrong: string;
  fontSerif?: string;
  fontSans?: string;
  fontMono?: string;
}

const DEFAULT_FONT_SERIF =
  '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif';
const DEFAULT_FONT_SANS =
  '"Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, sans-serif';
const DEFAULT_FONT_MONO = '"JetBrains Mono", "Cascadia Mono", Consolas, monospace';

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const lines: string[] = [];
  for (let i = 0; i < clean.length && lines.length < maxLines; i += maxChars) {
    lines.push(clean.slice(i, i + maxChars));
  }
  if (clean.length > maxChars * maxLines && lines.length > 0) {
    lines[lines.length - 1] = `${lines[lines.length - 1]!.slice(0, -1)}…`;
  }
  return lines;
}

/**
 * 从当前激活主题的 CSS 自定义属性读取卡片配色令牌。
 *
 * @returns 主题语义色彩快照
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
    inkPrimary: pick('--ink-primary', '--color-ink-primary', 'CanvasText'),
    inkSecondary: pick('--ink-secondary', '--color-ink-secondary', 'GrayText'),
    accentPrimary: pick('--accent-primary', '--color-accent-primary', 'Highlight'),
    borderStrong: pick('--border-strong', '--color-border-strong', 'GrayText'),
    fontSerif: pick('--font-family-serif', '--font-serif', DEFAULT_FONT_SERIF),
    fontSans: pick('--font-family-sans', '--font-sans', DEFAULT_FONT_SANS),
    fontMono: pick('--font-family-mono', '--font-mono', DEFAULT_FONT_MONO)
  };
}

function buildHexagramLinesSvg(binary: string, startX: number, startY: number, color: string): string {
  const bits = binary.padEnd(6, '1').slice(0, 6).split('').reverse();
  return bits
    .map((bit, idx) => {
      const y = startY + idx * 14;
      if (bit === '1') {
        return `<rect x="${startX}" y="${y}" width="84" height="7" rx="1.5" fill="${escapeXml(color)}" />`;
      }
      return (
        `<rect x="${startX}" y="${y}" width="37" height="7" rx="1.5" fill="${escapeXml(color)}" />` +
        `<rect x="${startX + 47}" y="${y}" width="37" height="7" rx="1.5" fill="${escapeXml(color)}" />`
      );
    })
    .join('');
}

/**
 * 生成遵循当前激活主题语义配色的古典卦盘分享卡片 SVG 文本。
 *
 * @param chart 排盘结果
 * @param verification 可选验卦复盘记录
 * @param palette 可选显式色彩快照（缺省自动读取当前主题 CSS 变量）
 * @returns 完整 SVG 文档字符串
 */
export function buildChartShareCardSvg(
  chart: ChartResult,
  verification?: VerificationRecord | null,
  palette: ChartCardThemePalette = readActiveThemeCardPalette()
): string {
  const width = 760;
  const height = 460;
  const fontSerif = escapeXml(palette.fontSerif || DEFAULT_FONT_SERIF);
  const fontSans = escapeXml(palette.fontSans || DEFAULT_FONT_SANS);
  const fontMono = escapeXml(palette.fontMono || DEFAULT_FONT_MONO);
  const schoolLabel = SCHOOL_LABELS[chart.mode];
  const ben = chart.hexagrams.ben;
  const bian = chart.hexagrams.bian;
  const p = chart.calendar.pillars;
  const ganzhiLine = `${p.year.ganzhi}年 · ${p.month.ganzhi}月 · ${p.day.ganzhi}日 · ${p.hour.ganzhi}时`;
  const summaryText =
    chart.mode === 'liuyao' && chart.liuyao
      ? chart.liuyao.diagnosis.summary
      : chart.mode === 'meihua' && chart.meihua
        ? chart.meihua.diagnosis.summary
        : chart.zhouyi?.diagnosis.summary ?? '';
  const questionLines = wrapText(chart.question || '（未填具体占问）', 34, 2);
  const summaryLines = wrapText(summaryText || '点击工作台查看完整经传与理法证据链。', 42, 4);
  const outcomeLabel =
    verification && verification.outcome !== 'pending'
      ? OUTCOME_META[verification.outcome].label
      : null;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect x="0" y="0" width="${width}" height="${height}" rx="20" fill="${escapeXml(palette.canvas)}" />
  <rect x="20" y="20" width="${width - 40}" height="${height - 40}" rx="14" fill="${escapeXml(palette.panel)}" stroke="${escapeXml(palette.borderStrong)}" stroke-width="1.5" />
  <text x="48" y="64" font-family="${fontSerif}" font-size="22" font-weight="700" fill="${escapeXml(palette.inkPrimary)}">易道卷宗 · ${escapeXml(schoolLabel)}</text>
  <text x="${width - 48}" y="62" text-anchor="end" font-family="${fontMono}" font-size="13" fill="${escapeXml(palette.inkSecondary)}">${escapeXml(chart.chartId)}</text>
  <text x="48" y="92" font-family="${fontSans}" font-size="13" fill="${escapeXml(palette.inkSecondary)}">${escapeXml(ganzhiLine)} ｜ 门类：${escapeXml(chart.category.name)}</text>
  ${
    outcomeLabel
      ? `<rect x="${width - 148}" y="76" width="100" height="24" rx="12" fill="${escapeXml(palette.accentPrimary)}" />` +
        `<text x="${width - 98}" y="92" text-anchor="middle" font-family="${fontSans}" font-size="12" font-weight="600" fill="${escapeXml(palette.panel)}">${escapeXml(outcomeLabel)}</text>`
      : ''
  }
  <line x1="48" y1="112" x2="${width - 48}" y2="112" stroke="${escapeXml(palette.borderStrong)}" stroke-width="1" stroke-opacity="0.5" />
  ${questionLines
    .map(
      (line, idx) =>
        `<text x="48" y="${142 + idx * 24}" font-family="${fontSerif}" font-size="17" font-weight="600" fill="${escapeXml(palette.inkPrimary)}">${escapeXml(line)}</text>`
    )
    .join('\n  ')}
  <g>
    <text x="48" y="210" font-family="${fontSerif}" font-size="14" font-weight="600" fill="${escapeXml(palette.accentPrimary)}">本卦 · ${escapeXml(ben.fullName)}</text>
    ${buildHexagramLinesSvg(ben.binary, 48, 224, palette.inkPrimary)}
  </g>
  ${
    bian
      ? `<g>
    <text x="176" y="210" font-family="${fontSerif}" font-size="14" font-weight="600" fill="${escapeXml(palette.accentPrimary)}">变卦 · ${escapeXml(bian.fullName)}</text>
    ${buildHexagramLinesSvg(bian.binary, 176, 224, palette.accentPrimary)}
  </g>`
      : ''
  }
  <g>
    <text x="${bian ? 310 : 184}" y="210" font-family="${fontSans}" font-size="13" font-weight="600" fill="${escapeXml(palette.inkSecondary)}">核心理法摘要</text>
    ${summaryLines
      .map(
        (line, idx) =>
          `<text x="${bian ? 310 : 184}" y="${236 + idx * 22}" font-family="${fontSans}" font-size="13" fill="${escapeXml(palette.inkPrimary)}">${escapeXml(line)}</text>`
      )
      .join('\n    ')}
  </g>
  <line x1="48" y1="382" x2="${width - 48}" y2="382" stroke="${escapeXml(palette.borderStrong)}" stroke-width="1" stroke-opacity="0.4" />
  <text x="48" y="410" font-family="${fontSans}" font-size="12" fill="${escapeXml(palette.inkSecondary)}">易道卷宗 · 正统三派理法隔离排盘</text>
  <text x="${width - 48}" y="410" text-anchor="end" font-family="${fontMono}" font-size="12" fill="${escapeXml(palette.inkSecondary)}">${escapeXml(chart.createdAt.slice(0, 10))}</text>
</svg>`;
}

/**
 * 将卦盘分享卡片渲染为高清 PNG Blob（默认至少 3x 倍率，并同步放大 SVG 根尺寸避免 1x 栅格化发虚）。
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
  const dpr =
    typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
      ? window.devicePixelRatio
      : 2;
  const targetScale =
    typeof scale === 'number' && Number.isFinite(scale) && scale > 0
      ? scale
      : Math.max(3, Math.ceil(dpr || 2));

  // 同步缩放 SVG 根 width/height 并保留原 viewBox，保证浏览器直接按目标分辨率栅格化矢量图形
  const openTagMatch = svgText.match(/<svg\b[^>]*>/i);
  const rawOpenTag = openTagMatch?.[0] ?? '';
  const widthMatch = rawOpenTag.match(/\bwidth="([\d.]+)"/i);
  const heightMatch = rawOpenTag.match(/\bheight="([\d.]+)"/i);
  const baseWidth = widthMatch ? Number(widthMatch[1]) : 760;
  const baseHeight = heightMatch ? Number(heightMatch[1]) : 460;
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
