import { memo, useMemo, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** MarkdownProse 组件属性。 */
export interface MarkdownProseProps {
  /** 待渲染的 Markdown 原文（支持流式未闭合片段）。 */
  content: string;
  className?: string;
}

type BlockNode =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { kind: 'hr' }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'paragraph'; text: string };

const HEADING_RE = /^(#{1,4})\s+(.+)$/;
const HR_RE = /^(?:---+|\*\*\*+|___+)\s*$/;
const UL_RE = /^[-*+]\s+(.+)$/;
const OL_RE = /^\d+\.\s+(.+)$/;
const TABLE_SEP_RE = /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

/**
 * 将 Markdown 原文解析为受控块级节点数组；对流式输出中尚未闭合的代码块保持纯文本降级不抛错。
 */
function parseMarkdownBlocks(raw: string): BlockNode[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1]!.length as 1 | 2 | 3 | 4,
        text: headingMatch[2]!.trim()
      });
      i += 1;
      continue;
    }

    if (HR_RE.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]!.trim())) {
      const headers = splitTableCells(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]!.trim();
        if (!rowLine || !rowLine.includes('|')) break;
        rows.push(splitTableCells(rowLine));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', lines: quoteLines });
      continue;
    }

    const ulMatch = trimmed.match(UL_RE);
    if (ulMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i]!.trim().match(UL_RE);
        if (!m) break;
        items.push(m[1]!);
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    const olMatch = trimmed.match(OL_RE);
    if (olMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i]!.trim().match(OL_RE);
        if (!m) break;
        items.push(m[1]!);
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!.trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        cur.startsWith('>') ||
        HEADING_RE.test(cur) ||
        HR_RE.test(cur) ||
        UL_RE.test(cur) ||
        OL_RE.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]!.trim()))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

const INLINE_TOKEN_RE = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/g;

/**
 * 解析行内 Markdown 语法为纯 React JSX 节点，拒绝非 http/https 链接协议以杜绝 XSS。
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(INLINE_TOKEN_RE);
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={key} className="font-semibold text-ink-primary">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={key} className="italic text-ink-primary">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={key}
          className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-[0.9em] text-accent-primary"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('[') && part.endsWith(')')) {
      const splitAt = part.indexOf('](');
      if (splitAt > 1) {
        const label = part.slice(1, splitAt);
        const href = part.slice(splitAt + 2, -1);
        if (href.startsWith('https://') || href.startsWith('http://')) {
          return (
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              className="underline decoration-accent-secondary/60 underline-offset-2 text-accent-secondary hover:decoration-accent-secondary"
            >
              {label}
            </a>
          );
        }
        return <span key={key}>{label}</span>;
      }
    }
    return part;
  });
}

/**
 * 轻量零依赖、无 XSS 的 Markdown 排版组件（纯 React JSX 渲染，不使用 dangerouslySetInnerHTML）。
 * 专为 AI 解卦流式输出与策略诊断报告设计，适配四套语义主题并支持未闭合流式片段平滑降级。
 *
 * @param props Markdown 原文与附加类名
 * @returns 结构化语义排版节点
 */
export const MarkdownProse = memo(function MarkdownProse({
  content,
  className
}: MarkdownProseProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  return (
    <div className={cn('flex flex-col gap-2 text-xs leading-relaxed text-ink-primary', className)}>
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;
        if (block.kind === 'heading') {
          if (block.level === 1) {
            return (
              <h1 key={key} className="mt-1 font-serif text-base font-bold text-ink-primary">
                {renderInline(block.text, key)}
              </h1>
            );
          }
          if (block.level === 2) {
            return (
              <h2
                key={key}
                className="mt-1.5 border-b border-border-subtle pb-1 font-serif text-sm font-bold text-ink-primary"
              >
                {renderInline(block.text, key)}
              </h2>
            );
          }
          if (block.level === 3) {
            return (
              <h3 key={key} className="mt-1 font-serif text-xs font-semibold text-accent-primary sm:text-[13px]">
                {renderInline(block.text, key)}
              </h3>
            );
          }
          return (
            <h4 key={key} className="font-serif text-xs font-semibold text-ink-primary">
              {renderInline(block.text, key)}
            </h4>
          );
        }
        if (block.kind === 'hr') {
          return <hr key={key} className="my-1 border-border-subtle" />;
        }
        if (block.kind === 'code') {
          return (
            <pre
              key={key}
              className="overflow-x-auto rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-2.5 font-mono text-[11px] leading-relaxed text-ink-secondary"
            >
              <code>{block.code}</code>
            </pre>
          );
        }
        if (block.kind === 'quote') {
          return (
            <blockquote
              key={key}
              className="border-l-2 border-accent-primary bg-surface-elevated/50 py-1.5 pl-3 pr-2 text-ink-secondary"
            >
              {block.lines.map((line, li) => (
                <p key={`${key}-q-${li}`}>{renderInline(line, `${key}-q-${li}`)}</p>
              ))}
            </blockquote>
          );
        }
        if (block.kind === 'ul') {
          return (
            <ul key={key} className="list-disc space-y-1 pl-5 text-ink-primary">
              {block.items.map((item, li) => (
                <li key={`${key}-u-${li}`}>{renderInline(item, `${key}-u-${li}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ol') {
          return (
            <ol key={key} className="list-decimal space-y-1 pl-5 text-ink-primary">
              {block.items.map((item, li) => (
                <li key={`${key}-o-${li}`}>{renderInline(item, `${key}-o-${li}`)}</li>
              ))}
            </ol>
          );
        }
        if (block.kind === 'table') {
          return (
            <div key={key} className="overflow-x-auto rounded-[var(--radius-control)] border border-border-subtle">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead className="bg-surface-elevated text-ink-secondary">
                  <tr>
                    {block.headers.map((head, hi) => (
                      <th
                        key={`${key}-h-${hi}`}
                        className="border-b border-border-subtle px-2.5 py-1.5 font-semibold"
                      >
                        {renderInline(head, `${key}-h-${hi}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={`${key}-r-${ri}`} className="border-b border-border-subtle last:border-b-0">
                      {row.map((cell, ci) => (
                        <td key={`${key}-c-${ri}-${ci}`} className="px-2.5 py-1.5 text-ink-primary">
                          {renderInline(cell, `${key}-c-${ri}-${ci}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={key} className="whitespace-pre-wrap text-ink-primary">
            {renderInline(block.text, key)}
          </p>
        );
      })}
    </div>
  );
});
