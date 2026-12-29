import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownProse } from '../src/components/primitives/MarkdownProse';

describe('MarkdownProse', () => {
  it('renders headings, emphasis, lists, quotes, code blocks, tables, and safe links', () => {
    const sample = [
      '## 断卦总纲',
      '主线为 **用神得生**，宜 *稳健推进*，参考 `世爻` 状态。',
      '> 伏神得月建扶助。',
      '- 要点一',
      '- 要点二',
      '1. 先观月日',
      '2. 再审动变',
      '| 维度 | 判断 |',
      '| --- | --- |',
      '| 财爻 | 偏旺 |',
      '```txt',
      '子孙生财',
      '```',
      '[安全链接](https://example.com) [危险链接](javascript:alert(1))'
    ].join('\n');

    const { container } = render(<MarkdownProse content={sample} />);

    expect(screen.getByRole('heading', { level: 2, name: '断卦总纲' })).toBeInTheDocument();
    expect(screen.getByText('用神得生').tagName).toBe('STRONG');
    expect(screen.getByText('稳健推进').tagName).toBe('EM');
    expect(screen.getByText('世爻').tagName).toBe('CODE');
    expect(screen.getByText('伏神得月建扶助。').closest('blockquote')).toBeInTheDocument();
    expect(screen.getByText('要点一')).toBeInTheDocument();
    expect(screen.getByText('先观月日')).toBeInTheDocument();
    expect(screen.getByText('财爻').tagName).toBe('TD');
    expect(screen.getByText('子孙生财').tagName).toBe('CODE');

    const safeLink = screen.getByRole('link', { name: '安全链接' });
    expect(safeLink).toHaveAttribute('href', 'https://example.com');
    expect(screen.queryByRole('link', { name: '危险链接' })).not.toBeInTheDocument();
    expect(screen.getByText('危险链接').tagName).toBe('SPAN');
    expect(container.textContent).not.toContain('## ');
    expect(container.textContent).not.toContain('**用神得生**');
  });

  it('gracefully handles unclosed streaming bold markers and fenced code blocks', () => {
    render(<MarkdownProse content={'### 正在推演\n**尚未闭合\n```json\n{"a": 1'} />);

    expect(screen.getByRole('heading', { level: 3, name: '正在推演' })).toBeInTheDocument();
    expect(screen.getByText('**尚未闭合')).toBeInTheDocument();
    expect(screen.getByText('{"a": 1')).toBeInTheDocument();
  });

  it('skips re-parsing unchanged content when parent re-renders', () => {
    let parseCalls = 0;
    const text = '**稳定** 内容\n\n- 条目一\n- 条目二';
    const content = {
      replace: (pattern: string | RegExp, replacement: string) => {
        parseCalls += 1;
        return text.replace(pattern, replacement);
      }
    } as unknown as string;
    const { rerender } = render(
      <div data-tick={1}>
        <MarkdownProse content={content} />
      </div>
    );
    expect(parseCalls).toBe(1);
    rerender(
      <div data-tick={2}>
        <MarkdownProse content={content} />
      </div>
    );
    rerender(
      <div data-tick={3}>
        <MarkdownProse content={content} />
      </div>
    );
    expect(parseCalls).toBe(1);
  });
});
