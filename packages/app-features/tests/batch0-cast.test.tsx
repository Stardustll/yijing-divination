import { divine, type ChartResult } from '@yijing/core';
import { ThemeProvider, ToastProvider } from '@yijing/ui';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CastView } from '../src/core-views/CastView';
import { WorkbenchView } from '../src/core-views/WorkbenchView';
import { createMemoryHost } from '../src/host/memoryHost';

const FORBIDDEN_TERMS = ['纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'];

/**
 * 扫描 DOM 文本节点与可访问/占位属性（含 Portal 挂载到 body 的抽屉）中的禁用词。
 *
 * @param root 扫描根节点
 * @param excludeSelector 需要排除的区域（例如并列展示其他流派说明的流派选择器）
 * @returns 命中的禁用词与位置描述列表
 */
function scanBanWordsInDom(root: HTMLElement, excludeSelector?: string): string[] {
  const hits: string[] = [];
  const isExcluded = (el: Element | null): boolean =>
    Boolean(excludeSelector && el instanceof Element && el.closest(excludeSelector));
  const check = (text: string, where: string): void => {
    for (const term of FORBIDDEN_TERMS) {
      const idx = text.indexOf(term);
      if (idx >= 0) {
        hits.push(`${term} @ ${where}: ${text.slice(Math.max(0, idx - 10), idx + term.length + 12)}`);
      }
    }
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      if (isExcluded(parent)) continue;
      const text = node.nodeValue ?? '';
      if (text.trim()) check(text, parent?.tagName.toLowerCase() ?? 'text');
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (isExcluded(el)) continue;
      for (const attr of ['placeholder', 'aria-label', 'title']) {
        const value = el.getAttribute(attr);
        if (value) check(value, `${el.tagName.toLowerCase()}[${attr}]`);
      }
    }
  }
  return hits;
}

/**
 * 从当前激活的仪轨实时预览 SVG 读取「上→初」爻值并反转为 [初爻..上爻]。
 *
 * @returns 六爻数值数组
 */
function readRitualPreviewLines(): number[] {
  const section = screen.getByLabelText('起卦仪轨');
  const svgs = Array.from(section.querySelectorAll('svg')).filter(
    (svg) => svg.getAttribute('width') === '96'
  );
  expect(svgs).toHaveLength(6);
  const topToBottom = svgs.map((svg) => {
    const rects = Array.from(svg.querySelectorAll('rect'));
    const isYang = rects.some(
      (rect) => rect.getAttribute('width') === '74' && rect.getAttribute('fill') !== 'none'
    );
    const mark = svg.querySelector('text')?.textContent?.trim() ?? '';
    if (isYang) return mark === '○' ? 9 : 7;
    return mark === '✕' ? 6 : 8;
  });
  return topToBottom.reverse();
}

/**
 * 注入确定性 CSPRNG 实现，使仪轨摇出的爻值可复现并便于与落盘结果比对。
 */
function spyDeterministicCrypto(): void {
  let seq = 0;
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((
    array: ArrayBufferView
  ) => {
    if (array instanceof Uint32Array) {
      for (let i = 0; i < array.length; i += 1) array[i] = Math.imul(seq++, 2654435761) >>> 0;
    } else if (array instanceof Uint8Array) {
      for (let i = 0; i < array.length; i += 1) array[i] = seq++ & 0xff;
    }
    return array;
  }) as unknown as typeof globalThis.crypto.getRandomValues);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('batch0 divination UI regressions (P1-25 / P1-26 / P1-27)', () => {
  it('P1-26：三钱仪轨 onComplete 后落盘 chart.casting.lines 严格等于界面摇出爻值', async () => {
    const user = userEvent.setup({ delay: null });
    spyDeterministicCrypto();

    const host = createMemoryHost();
    let saved: ChartResult | null = null;
    render(
      <ThemeProvider>
        <ToastProvider>
          <CastView host={host} onCastComplete={(chart) => { saved = chart; }} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: '即刻成六爻' }));
    await waitFor(() => {
      expect(saved).not.toBeNull();
    });
    const previewLines = readRitualPreviewLines();
    expect(saved!.method).toBe('manual');
    expect(saved!.casting.method).toBe('manual');
    expect(saved!.casting.lines).toEqual(previewLines);
    const detail = await host.storage.getReadingDetail(saved!.chartId);
    expect((detail!.chart as unknown as { casting: { lines: number[] } }).casting.lines).toEqual(previewLines);
  });

  it('P1-26：大衍仪轨 onComplete 后落盘 chart.casting.lines 严格等于界面摇出爻值', async () => {
    const user = userEvent.setup({ delay: null });
    spyDeterministicCrypto();

    const host = createMemoryHost();
    let saved: ChartResult | null = null;
    render(
      <ThemeProvider>
        <ToastProvider>
          <CastView host={host} onCastComplete={(chart) => { saved = chart; }} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('tab', { name: '大衍筮法' }));
    await user.click(screen.getByRole('button', { name: '即刻十八变成卦' }));
    await waitFor(() => {
      expect(saved).not.toBeNull();
    });
    const previewLines = readRitualPreviewLines();
    expect(saved!.method).toBe('manual');
    expect(saved!.casting.lines).toEqual(previewLines);
  });

  it('P1-25：CastView 自定义 datetime-local 起卦显式传本地偏移，时柱/日柱/农历/梅花时间卦正确', async () => {
    const user = userEvent.setup({ delay: null });
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-480);
    const host = createMemoryHost();
    let saved: ChartResult | null = null;
    render(
      <ThemeProvider>
        <ToastProvider>
          <CastView host={host} onCastComplete={(chart) => { saved = chart; }} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: /梅花易数/ }));
    await user.click(screen.getByRole('button', { name: '指定时刻' }));
    const datetimeInput = screen.getByLabelText('起卦时刻（公历）');
    fireEvent.change(datetimeInput, { target: { value: '2024-05-10T10:00' } });
    await user.click(screen.getByRole('button', { name: '以当前时刻起梅花卦' }));

    await waitFor(() => {
      expect(saved).not.toBeNull();
    });
    expect(saved!.calendar.utcOffsetMinutes).toBe(480);
    expect(saved!.calendar.pillars.hour.ganzhi).toBe('己巳');
    expect(saved!.calendar.pillars.day.ganzhi).toBe('甲戌');
    expect(saved!.calendar.lunar.display).toBe('2024年四月初三');
    expect(saved!.hexagrams.ben.fullName).toBe('雷泽归妹');
  });

  it('P1-25：CastView 自定义时刻按所选日期计算本地偏移（跨夏令时冬夏两例）', async () => {
    const user = userEvent.setup({ delay: null });
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function (this: Date) {
      // 模拟 America/New_York：冬令时 EST(UTC-5)=+300，夏令时 EDT(UTC-4)=+240
      const month = this.getMonth();
      return month >= 3 && month <= 10 ? 240 : 300;
    });
    const host = createMemoryHost();
    const charts: ChartResult[] = [];
    const handleCastComplete = (chart: ChartResult) => {
      charts.push(chart);
    };
    render(
      <ThemeProvider>
        <ToastProvider>
          <CastView host={host} onCastComplete={handleCastComplete} />
        </ToastProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: /梅花易数/ }));
    await user.click(screen.getByRole('button', { name: '指定时刻' }));
    const datetimeInput = screen.getByLabelText('起卦时刻（公历）');
    const cases = [
      { value: '2024-01-15T10:00', offset: -300 },
      { value: '2024-07-15T10:00', offset: -240 }
    ];
    for (const [idx, item] of cases.entries()) {
      fireEvent.change(datetimeInput, { target: { value: item.value } });
      await user.click(screen.getByRole('button', { name: '以当前时刻起梅花卦' }));
      await waitFor(() => {
        expect(charts).toHaveLength(idx + 1);
      });
      await waitFor(() => {
        expect(screen.getByRole('button', { name: '以当前时刻起梅花卦' })).not.toBeDisabled();
      });
      const chart = charts[idx];
      expect(chart.calendar.utcOffsetMinutes).toBe(item.offset);
      expect(chart.calendar.civilTime.formatted).toBe(`${item.value.replace('T', ' ')}:00`);
      expect(chart.calendar.pillars.hour.branch).toBe('巳');
    }
  });

  it('P1-27：CastView 梅花/古筮文本、placeholder 与 aria-label 零命中 10 个禁用词', async () => {
    const user = userEvent.setup({ delay: null });
    const host = createMemoryHost();
    render(
      <ThemeProvider>
        <ToastProvider>
          <CastView host={host} onCastComplete={() => {}} />
        </ToastProvider>
      </ThemeProvider>
    );

    for (const schoolLabel of ['梅花易数', '周易古筮']) {
      await user.click(screen.getByRole('button', { name: new RegExp(schoolLabel) }));
      const questionInput = screen.getByLabelText('占问事项');
      fireEvent.change(questionInput, { target: { value: '财运和事业一起看看' } });
      if (schoolLabel === '梅花易数') {
        for (const tabName of ['报数起卦', '字占起卦', '手动选爻', '时间起卦']) {
          await user.click(screen.getByRole('tab', { name: tabName }));
          expect(
            scanBanWordsInDom(document.body, '[data-testid="school-selector"]'),
            `CastView 梅花「${tabName}」页`
          ).toEqual([]);
        }
      } else {
        expect(
          scanBanWordsInDom(document.body, '[data-testid="school-selector"]'),
          'CastView 古筮页'
        ).toEqual([]);
      }
    }
  });

  it('P1-27：WorkbenchView 梅花/古筮文本、属性与验卦 Portal 抽屉零命中 10 个禁用词', async () => {
    const user = userEvent.setup({ delay: null });
    const charts: Array<[string, ChartResult]> = [
      ['meihua', divine({
        mode: 'meihua',
        method: 'manual',
        lines: [7, 7, 9, 7, 7, 7],
        question: '梅花复盘抽屉术语隔离',
        datetime: '2024-05-10T10:00:00+08:00',
        ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' }
      })],
      ['zhouyi', divine({
        mode: 'zhouyi',
        method: 'manual',
        lines: [9, 7, 7, 7, 7, 7],
        question: '古筮复盘抽屉术语隔离',
        datetime: '2024-06-21T12:00:00+08:00'
      })]
    ];

    for (const [label, chart] of charts) {
      const host = createMemoryHost({ initialCharts: [chart] });
      const { unmount } = render(
        <ThemeProvider>
          <ToastProvider>
            <WorkbenchView host={host} chart={chart} onGoCast={() => {}} />
          </ToastProvider>
        </ThemeProvider>
      );
      expect(scanBanWordsInDom(document.body), `WorkbenchView ${label} 主视图`).toEqual([]);

      await user.click(screen.getByRole('button', { name: /验卦复盘/ }));
      await waitFor(() => {
        expect(screen.getByText(/验卦复盘（第 1 \/ 3 步）/)).toBeInTheDocument();
      });
      expect(scanBanWordsInDom(document.body), `WorkbenchView ${label} 验卦第1步`).toEqual([]);
      await user.click(screen.getByRole('button', { name: '下一步' }));
      expect(scanBanWordsInDom(document.body), `WorkbenchView ${label} 验卦第2步`).toEqual([]);
      await user.click(screen.getByRole('button', { name: '下一步' }));
      expect(scanBanWordsInDom(document.body), `WorkbenchView ${label} 验卦第3步Portal`).toEqual([]);
      expect(screen.getByLabelText('个人复盘心得')).toHaveAttribute(
        'placeholder',
        label === 'meihua'
          ? '记录体用生克、互变趋势与应期信号哪些最值得日后留意'
          : '记录卦爻辞取舍与应期信号哪些最值得日后留意'
      );
      unmount();
    }
  });
});
