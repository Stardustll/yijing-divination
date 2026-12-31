import { divine, type ChartResult } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { LibraryView } from '../src/core-views/LibraryView';
import { getJiaoHexNumber, searchLibrary } from '../src/lib/libraryIndex';
import { createMemoryHost } from '../src/host/memoryHost';
import type { AppHostAdapter } from '../src/host/types';

/** 渲染典籍库视图（Theme + Toast 包裹）。 */
function renderLibrary(host?: AppHostAdapter, onOpenReading?: (chart: ChartResult) => void) {
  return render(
    <ThemeProvider>
      <ToastProvider>
        <LibraryView host={host} onOpenReading={onOpenReading} />
      </ToastProvider>
    </ThemeProvider>
  );
}

/** 构造测试用梅花原盘（固定起卦数保证确定性）。 */
function makeMeihuaChart(question: string): ChartResult {
  return divine({
    mode: 'meihua',
    method: 'numbers',
    numbers: [3, 8],
    question,
    datetime: '2025-05-10T10:30:00+08:00'
  });
}

describe('LibraryView P1-2 关联推演与全文检索', () => {
  it('maps jiao hexagram correctly: 既济 ↔ 未济、泰 ↔ 否、纯卦为自身', () => {
    // 水火既济（63）binary 101010 → 上下经卦互易 010101 → 火水未济（64）
    expect(getJiaoHexNumber('101010')).toBe(64);
    expect(getJiaoHexNumber('010101')).toBe(63);
    // 地天泰（11）binary 111000 → 000111 → 天地否（12）
    expect(getJiaoHexNumber('111000')).toBe(12);
    expect(getJiaoHexNumber('000111')).toBe(11);
    // 纯卦（乾 111111 / 坤 000000）交卦为自身
    expect(getJiaoHexNumber('111111')).toBe(1);
    expect(getJiaoHexNumber('000000')).toBe(2);
  });

  it('expands hu/cuo/zong/jiao scripture compare, enters related hexagram and goes back', async () => {
    const user = userEvent.setup({ delay: null });
    renderLibrary();

    const matrix = screen.getByTestId('hexagram-matrix');
    await user.click(matrix.querySelector('[data-hex-number="63"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/第 63 卦 · 水火既济/)).toBeInTheDocument();
    });

    // 交卦 tab 展示未济
    expect(screen.getByTestId('library-relation-tab-jiao').textContent).toContain('交卦：火水未济');

    // 展开交卦经文对照：双栏对照卡
    await user.click(screen.getByTestId('library-relation-tab-jiao'));
    const compare = await screen.findByTestId('library-relation-compare');
    expect(compare.textContent).toContain('本卦 · 第 63 卦 水火既济');
    expect(compare.textContent).toContain('交卦 · 第 64 卦 火水未济');
    expect(compare.textContent).toContain('卦辞');
    expect(compare.textContent).toContain('大象');
    expect(compare.textContent).toContain('白话古注');

    // 折叠后再展开错卦对照
    await user.click(screen.getByTestId('library-relation-tab-jiao'));
    expect(screen.queryByTestId('library-relation-compare')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('library-relation-tab-cuo'));
    const compare2 = await screen.findByTestId('library-relation-compare');
    expect(compare2.textContent).toContain('错卦 · 第 64 卦 火水未济');

    // 进入关联卦详情 → 顶部出现「返回上一卦」
    await user.click(screen.getByTestId('library-relation-enter'));
    await waitFor(() => {
      expect(screen.getByText(/第 64 卦 · 火水未济/)).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('library-back-button'));
    await waitFor(() => {
      expect(screen.getByText(/第 63 卦 · 水火既济/)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('library-back-button')).not.toBeInTheDocument();

    // 快速跳转按钮也维护历史栈（点交卦按钮直达未济后返回）
    const jiaoJump = screen.getAllByRole('button', { name: /交卦：火水未济/ })
      .find((el) => el.getAttribute('data-testid') !== 'library-relation-tab-jiao') as HTMLElement;
    await user.click(jiaoJump);
    await waitFor(() => {
      expect(screen.getByText(/第 64 卦 · 火水未济/)).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('library-back-button'));
    await waitFor(() => {
      expect(screen.getByText(/第 63 卦 · 水火既济/)).toBeInTheDocument();
    });

    // 关闭抽屉清空历史栈：重新打开其他卦无返回按钮
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByText(/第 63 卦 · 水火既济/)).not.toBeInTheDocument();
    });
    await user.click(matrix.querySelector('[data-hex-number="1"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/第 1 卦 · 乾为天/)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('library-back-button')).not.toBeInTheDocument();
  });

  it('searches 384 yaoci full text with card snippet and drawer line highlight', async () => {
    const user = userEvent.setup({ delay: null });
    renderLibrary();

    // 「潜龙」命中乾为天初九爻辞与小象
    await user.type(screen.getByLabelText('搜索六十四卦'), '潜龙');
    const matrix = screen.getByTestId('hexagram-matrix');
    expect(matrix.querySelectorAll('[data-hex-number]').length).toBe(1);
    const snippet = screen.getByTestId('library-match-1');
    expect(snippet.textContent).toContain('初九：潜龙，勿用。');

    // 打开详情抽屉：命中爻位高亮 data-matched-line="true"
    await user.click(matrix.querySelector('[data-hex-number="1"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/第 1 卦 · 乾为天/)).toBeInTheDocument();
    });
    const matched = document.querySelectorAll('[data-matched-line="true"]');
    expect(matched.length).toBe(1);
    expect(matched[0].textContent).toContain('初九');
    expect(matched[0].textContent).toContain('潜龙，勿用。');

    // 关闭抽屉后切换关键词验证彖传命中
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByText(/第 1 卦 · 乾为天/)).not.toBeInTheDocument();
    });
    await user.clear(screen.getByLabelText('搜索六十四卦'));
    await user.type(screen.getByLabelText('搜索六十四卦'), '大哉乾元');
    expect(matrix.querySelectorAll('[data-hex-number]').length).toBe(1);
    expect(screen.getByTestId('library-match-1').textContent).toContain('大哉乾元');
  });

  it('shows ben/bian role badges and verification outcome badges on personal readings', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    const chart = makeMeihuaChart('典籍库徽章验证');
    await host.storage.saveReading(chart);
    await host.storage.upsertVerification(chart.chartId, {
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      feedbackTags: ['应期准确'],
      actualEvent: '项目如期推进',
      userNotes: '卦理吻合'
    });
    const openedCharts: ChartResult[] = [];
    renderLibrary(host, (c) => {
      openedCharts.push(c);
    });

    // 以本卦全名匹配打开该卦
    const benNumber = chart.hexagrams.ben.number;
    const matrix = screen.getByTestId('hexagram-matrix');
    await user.click(matrix.querySelector(`[data-hex-number="${benNumber}"]`) as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/我的此卦记录（1）/)).toBeInTheDocument();
    });

    // 本卦角色徽章 + 验卦结论徽章（复用 OUTCOME_META 文案）
    const readingRow = screen.getByText('典籍库徽章验证').closest('button') as HTMLElement;
    expect(readingRow.textContent).toContain('本卦');
    expect(readingRow.textContent).toContain('准确应验');

    // 点击记录回调 onOpenReading 携带完整卦盘
    await user.click(readingRow);
    expect(openedCharts[0]?.chartId).toBe(chart.chartId);
  });

  it('pure index searchLibrary covers yaoci/xiaoxiang/tuanzhuan and returns empty on blank keyword', () => {
    expect(searchLibrary('').size).toBe(0);
    const yaoci = searchLibrary('履霜');
    expect(yaoci.get(2)?.snippets[0]?.linePosition).toBe(1);
    expect(yaoci.get(2)?.snippets[0]?.snippet).toContain('履霜');
    expect(yaoci.get(2)?.matchedLines).toEqual([1]);
    const tuan = searchLibrary('大哉乾元');
    expect(tuan.has(1)).toBe(true);
  });

  it('returns full matched lines even when card snippets are capped at 2 (search 龙 on 乾)', () => {
    const res = searchLibrary('龙').get(1);
    // 乾为天：彖传 + 初/二/五/上爻辞或小象均含「龙」，卡片摘录仅保留前 2 条
    expect(res?.snippets.length).toBe(2);
    expect(res?.matchedLines).toEqual([1, 2, 5, 6]);
  });

  it('does not render internal name/pinyin haystack on card when searching by hexagram name', async () => {
    const user = userEvent.setup({ delay: null });
    renderLibrary();
    await user.type(screen.getByLabelText('搜索六十四卦'), '乾');
    const matrix = screen.getByTestId('hexagram-matrix');
    // 卦名命中参与过滤但不出现在摘录条，卡片不展示 `qian` 拼接串
    const cards = matrix.querySelectorAll('[data-hex-number]');
    expect(cards.length).toBeGreaterThanOrEqual(1);
    for (const card of cards) {
      expect(card.textContent).not.toContain('qian');
    }
    // 卦名类命中不进摘录：乾为天（搜「乾」还会命中彖传/卦辞类文本，但不会出现内部拼接行）
    const snippet = matrix.querySelector('[data-testid="library-match-1"]');
    if (snippet) {
      expect(snippet.textContent).not.toContain('1 乾 乾为天 qian 乾');
    }
  });
});
