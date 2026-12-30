import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { HexagramSvgChart } from '../src/components/divination/HexagramSvgChart';
import type { LineAnnotation, SanheGroup } from '../src/components/divination/types';

const SAMPLE_LIUYAO_LINES: LineAnnotation[] = [
  {
    position: 1,
    label: '初九',
    bit: '1',
    value: 9,
    isMoving: true,
    liushen: '青龙',
    liuqin: '子孙',
    ganzhi: '甲子',
    branch: '子',
    element: '水',
    monthStrength: '旺',
    changed: { bit: '0', liuqin: '父母', ganzhi: '丁巳', branch: '巳', element: '火' },
    badges: [{ code: 'huitouke', label: '回头克', tone: 'danger' }]
  },
  {
    position: 2,
    label: '六二',
    bit: '0',
    value: 8,
    isMoving: false,
    liushen: '朱雀',
    liuqin: '父母',
    ganzhi: '甲寅',
    branch: '寅',
    element: '木',
    monthStrength: '相',
    isXunkong: true,
    fushen: {
      liuqin: '妻财',
      ganzhi: '甲午',
      branch: '午',
      element: '火',
      relationToFei: '飞生伏(长生)',
      usable: true
    }
  },
  {
    position: 3,
    label: '九三',
    bit: '1',
    value: 9,
    isMoving: true,
    liushen: '勾陈',
    liuqin: '兄弟',
    ganzhi: '甲辰',
    branch: '辰',
    element: '土',
    monthStrength: '休',
    isShi: true,
    isYuepo: true,
    changed: { bit: '0', liuqin: '官鬼', ganzhi: '戊申', branch: '申', element: '金' }
  },
  {
    position: 4,
    label: '六四',
    bit: '0',
    value: 8,
    isMoving: false,
    liushen: '螣蛇',
    liuqin: '官鬼',
    ganzhi: '壬午',
    branch: '午',
    element: '火',
    monthStrength: '囚',
    isAndong: true
  },
  {
    position: 5,
    label: '九五',
    bit: '1',
    value: 9,
    isMoving: true,
    liushen: '白虎',
    liuqin: '父母',
    ganzhi: '壬申',
    branch: '申',
    element: '金',
    monthStrength: '旺',
    changed: { bit: '0', liuqin: '妻财', ganzhi: '癸亥', branch: '亥', element: '水' }
  },
  {
    position: 6,
    label: '上六',
    bit: '0',
    value: 8,
    isMoving: false,
    liushen: '玄武',
    liuqin: '妻财',
    ganzhi: '壬戌',
    branch: '戌',
    element: '土',
    monthStrength: '死',
    isYing: true,
    isRipo: true
  }
];

const SAMPLE_SANHE: SanheGroup[] = [
  {
    type: '三动成局',
    complete: true,
    branches: ['申', '子', '辰'],
    element: '水',
    liuqin: '子孙',
    positions: [1, 3, 5]
  }
];

describe('HexagramSvgChart', () => {
  it('renders liuyao chart with ben/hu/bian, school badges, and interactive shi-ying/moving/fushen/sanhe linkage', async () => {
    const user = userEvent.setup({ delay: null });
    const onLineSelect = vi.fn();
    const onTextRefSelect = vi.fn();

    const { container } = render(
      <HexagramSvgChart
        school="liuyao"
        ben={{
          fullName: '水火既济',
          unicode: '䷾',
          binary: '101010',
          palace: '坎',
          palaceElement: '水',
          palaceRank: '三世'
        }}
        bian={{
          fullName: '地泽临',
          unicode: '䷒',
          binary: '000000'
        }}
        hu={{
          fullName: '火水未济',
          unicode: '䷿',
          binary: '010101'
        }}
        lines={SAMPLE_LIUYAO_LINES}
        sanhe={SAMPLE_SANHE}
        onLineSelect={onLineSelect}
        onTextRefSelect={onTextRefSelect}
      />
    );

    // 视觉自上而下排布：第 6 爻在最顶，第 1 爻在最底
    const renderedRows = Array.from(container.querySelectorAll<HTMLElement>('[data-line-row]')).map(
      (el) => el.dataset.lineRow
    );
    expect(renderedRows).toEqual(['6', '5', '4', '3', '2', '1']);
    expect(screen.getByTestId('hexagram-hu-panel')).toHaveTextContent('火水未济');

    // 六爻专属标签齐全：六神、伏神、旬空、月破、暗动、日破、三合局
    expect(screen.getByText('青龙')).toBeInTheDocument();
    expect(screen.getByText('旬空')).toBeInTheDocument();
    expect(screen.getByText('月破')).toBeInTheDocument();
    expect(screen.getByText('暗动')).toBeInTheDocument();
    expect(screen.getByText('日破')).toBeInTheDocument();
    expect(screen.getByText(/伏妻财午火/)).toBeInTheDocument();

    // 悬浮第 3 爻（世爻 + 动爻 + 三合局成员）触发：世应联动(6)、三合联动(1,5)、动变高亮(3)
    const row3 = container.querySelector<HTMLElement>('[data-line-row="3"]')!;
    await user.hover(row3);
    expect(row3.dataset.highlightRole).toBe('active');
    expect(container.querySelector<HTMLElement>('[data-line-row="6"]')?.dataset.highlightRole).toBe(
      'shi-ying-pair'
    );
    expect(container.querySelector<HTMLElement>('[data-line-row="1"]')?.dataset.highlightRole).toBe(
      'sanhe-member'
    );
    expect(container.querySelector<HTMLElement>('[data-line-row="5"]')?.dataset.highlightRole).toBe(
      'sanhe-member'
    );
    expect(
      container.querySelector<HTMLElement>('[data-changed-line="3"]')?.dataset.changedHighlighted
    ).toBe('true');
    expect(
      container.querySelector<HTMLElement>('[data-sanhe-index="0"]')?.dataset.sanheHighlighted
    ).toBe('true');

    // 悬浮第 2 爻（含伏神）触发伏神高亮
    const row2 = container.querySelector<HTMLElement>('[data-line-row="2"]')!;
    await user.hover(row2);
    expect(
      container.querySelector<HTMLElement>('[data-fushen-for="2"]')?.dataset.fushenHighlighted
    ).toBe('true');

    // 点击行、点击伏神、点击规则徽章分别触发 onLineSelect / onTextRefSelect
    await user.click(row3);
    expect(onLineSelect).toHaveBeenCalledWith(3);

    await user.click(container.querySelector<HTMLElement>('[data-fushen-for="2"]')!);
    expect(onTextRefSelect).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'fushen', position: 2 })
    );

    await user.click(screen.getByRole('button', { name: '月破' }));
    expect(onTextRefSelect).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'rule', id: 'yuepo', label: '月破', position: 3 })
    );

    // 悬浮三合局徽章直接高亮全部成员爻 [1, 3, 5] 而不误触世应联动
    await user.unhover(row2);
    const sanheChip = container.querySelector<HTMLElement>('[data-sanhe-index="0"]')!;
    await user.hover(sanheChip);
    expect(container.querySelector<HTMLElement>('[data-line-row="1"]')?.dataset.highlightRole).toBe(
      'sanhe-member'
    );
    expect(container.querySelector<HTMLElement>('[data-line-row="3"]')?.dataset.highlightRole).toBe(
      'sanhe-member'
    );
    expect(container.querySelector<HTMLElement>('[data-line-row="5"]')?.dataset.highlightRole).toBe(
      'sanhe-member'
    );
    expect(container.querySelector<HTMLElement>('[data-line-row="6"]')?.dataset.highlightRole).toBe(
      'none'
    );
  });

  it('strictly isolates meihua from liuyao tags and highlights ti-yong trigram group on hover', async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = render(
      <HexagramSvgChart
        school="meihua"
        ben={{ fullName: '乾为天', unicode: '䷀', binary: '111111' }}
        bian={{ fullName: '天风姤', unicode: '䷫', binary: '011111' }}
        hu={{ fullName: '乾为天', unicode: '䷀', binary: '111111' }}
        lines={SAMPLE_LIUYAO_LINES}
        sanhe={SAMPLE_SANHE}
        meihua={{
          tiPosition: 'upper',
          movingLine: 1,
          huFromChanged: true,
          tiTrigram: { name: '乾', symbol: '☰', element: '金', strength: '旺' },
          benYongTrigram: { name: '乾', symbol: '☰', element: '金' },
          bianYongTrigram: { name: '巽', symbol: '☴', element: '木' },
          stages: {
            start: { relation: '体用比和', level: '次吉', tone: 'good' },
            outcome: { relation: '体克用', level: '小吉', tone: 'neutral' }
          }
        }}
      />
    );

    // 梅花专属标识存在
    expect(screen.getByText('上体下用')).toBeInTheDocument();
    expect(screen.getByText('乾坤无互·互其变卦')).toBeInTheDocument();
    expect(screen.getByText(/本用：体用比和/)).toBeInTheDocument();

    // 严格派别隔离：即使传入了六爻字段，梅花盘面绝不出现六亲/六神/世应/旬空/月破/暗动/日破/伏神/三合局
    for (const forbidden of ['青龙', '子孙', '旬空', '月破', '暗动', '日破', '伏妻财', '三合局']) {
      expect(screen.queryByText(new RegExp(forbidden))).not.toBeInTheDocument();
    }
    expect(container.querySelector('[data-shi-ying]')).toBeNull();

    // 悬浮上卦第 5 爻，高亮同经卦（4, 6）体卦组
    const row5 = container.querySelector<HTMLElement>('[data-line-row="5"]')!;
    await user.hover(row5);
    expect(container.querySelector<HTMLElement>('[data-line-row="4"]')?.dataset.highlightRole).toBe(
      'ti-yong-group'
    );
    expect(container.querySelector<HTMLElement>('[data-line-row="6"]')?.dataset.highlightRole).toBe(
      'ti-yong-group'
    );
  });

  it('renders zhouyi chart with zhengying hover linkage, clickable texts, and zero liuyao leakage', async () => {
    const user = userEvent.setup({ delay: null });
    const onTextRefSelect = vi.fn();

    const zhouyiLines: LineAnnotation[] = SAMPLE_LIUYAO_LINES.map((item) => ({
      ...item,
      dangwei: item.position % 2 === 1,
      dezhong: item.position === 2 || item.position === 5,
      zhengying: true,
      partnerPosition: (item.position <= 3 ? item.position + 3 : item.position - 3) as LineAnnotation['position'],
      yaoci: `${item.label}：利涉大川`
    }));

    const { container } = render(
      <HexagramSvgChart
        school="zhouyi"
        ben={{ fullName: '水火既济', unicode: '䷾', binary: '101010' }}
        bian={{ fullName: '水天需', unicode: '䷄', binary: '111010' }}
        lines={zhouyiLines}
        sanhe={SAMPLE_SANHE}
        zhouyi={{
          ruleName: '一爻变（占本卦第2爻爻辞）',
          focusPositions: [2],
          primaryTexts: [
            {
              id: 'yaoci-primary-2',
              role: '主占·本卦变爻',
              label: '水火既济·六二',
              text: '妇丧其茀，勿逐，七日得。',
              sourceType: 'yaoci',
              position: 2,
              hexagramName: '水火既济'
            }
          ]
        }}
        onTextRefSelect={onTextRefSelect}
      />
    );

    expect(screen.getByText('一爻变（占本卦第2爻爻辞）')).toBeInTheDocument();
    expect(container.querySelector('[data-shi-ying]')).toBeNull();
    expect(screen.queryByText('青龙')).not.toBeInTheDocument();
    expect(screen.queryByText('旬空')).not.toBeInTheDocument();

    const row2 = container.querySelector<HTMLElement>('[data-line-row="2"]')!;
    await user.hover(row2);
    expect(container.querySelector<HTMLElement>('[data-line-row="5"]')?.dataset.highlightRole).toBe(
      'zhengying-pair'
    );

    await user.click(within(container).getByRole('button', { name: /主占·本卦变爻：水火既济·六二/ }));
    expect(onTextRefSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'yaoci',
        id: 'yaoci-primary-2',
        position: 2
      })
    );
  });

  it('supports ArrowUp/ArrowDown keyboard line navigation and renders school-isolated legend', async () => {
    const user = userEvent.setup({ delay: null });
    const onLineSelect = vi.fn();

    const { container, rerender } = render(
      <HexagramSvgChart
        school="liuyao"
        ben={{ fullName: '乾为天', unicode: '䷀', binary: '111111' }}
        lines={SAMPLE_LIUYAO_LINES}
        sanhe={SAMPLE_SANHE}
        onLineSelect={onLineSelect}
      />
    );

    const legendLiuyao = screen.getByTestId('hexagram-legend');
    expect(legendLiuyao.textContent).toContain('世应联动');
    expect(legendLiuyao.textContent).toContain('三合局');
    expect(legendLiuyao.textContent).toContain('伏神');

    const row3 = container.querySelector<HTMLElement>('[data-line-row="3"]')!;
    row3.focus();
    await user.keyboard('{ArrowUp}');
    expect(onLineSelect).toHaveBeenLastCalledWith(4);
    await user.keyboard('{ArrowDown}');
    expect(onLineSelect).toHaveBeenLastCalledWith(3);

    rerender(
      <HexagramSvgChart
        school="meihua"
        ben={{ fullName: '乾为天', unicode: '䷀', binary: '111111' }}
        lines={SAMPLE_LIUYAO_LINES}
      />
    );
    const legendMeihua = screen.getByTestId('hexagram-legend');
    expect(legendMeihua.textContent).toContain('上下经卦同气');
    expect(legendMeihua.textContent).not.toMatch(/世应|三合|伏神|纳甲|六亲|六神/);
  });

  it('uses lightweight hu panel, aligned primary spine, and dedicated strength slot across breakpoints', () => {
    const compactLines = SAMPLE_LIUYAO_LINES.map((line) =>
      line.position === 3
        ? { ...line, isMoving: false, value: 7 as const, isYuepo: false }
        : line
    );
    const { container } = render(
      <HexagramSvgChart
        school="liuyao"
        ben={{ fullName: '水地比', unicode: '䷇', binary: '000010' }}
        hu={{ fullName: '山地剥', unicode: '䷖', binary: '000001' }}
        lines={compactLines}
      />
    );

    const huPanel = screen.getByTestId('hexagram-hu-panel');
    expect(huPanel.className).toContain('hidden');
    expect(huPanel.className).toContain('@[540px]:flex');
    const huSvg = huPanel.querySelector('svg');
    expect(huSvg?.getAttribute('width')).toBe('32');
    expect(huSvg?.getAttribute('height')).toBe('34');

    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-line-row]'));
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row.className).toContain('grid');
      expect(row.className).toContain('py-1.5');
      expect(row.className).toContain('gap-x-1.5');
      expect(row.querySelector('[data-line-track="primary"]')).not.toBeNull();
    }

    const row3 = container.querySelector<HTMLElement>('[data-line-row="3"]')!;
    expect(row3.className).toContain('bg-accent-primary-soft');
    expect(row3.textContent).toContain('九三');
    expect(row3.textContent).not.toContain('三爻');
    expect(row3.querySelector('svg')?.getAttribute('class')).toContain('w-[72px]');

    // 旺衰独占独立固定印章槽，不在窄屏消失也不混入长规则徽章区
    const row2 = container.querySelector<HTMLElement>('[data-line-row="2"]')!;
    const strength = within(row2).getByText('相');
    expect(strength).toHaveAttribute('data-month-strength', '相');
    expect(strength.closest('[data-line-track="annotations"]')).toBeNull();
  });

  it('keeps fushen out of primary alignment spine, deduplicates fushen badges, and prevents mid-width collisions', async () => {
    const user = userEvent.setup({ delay: null });
    const onTextRefSelect = vi.fn();
    const linesWithDupFushenAndLongBadges: LineAnnotation[] = SAMPLE_LIUYAO_LINES.map((line) => {
      if (line.position === 1) {
        return {
          ...line,
          badges: [
            { code: 'huitousheng', label: '回头生', tone: 'good' },
            { code: 'huajue', label: '土化巳(论生不绝)', tone: 'info' }
          ]
        };
      }
      if (line.position === 2) {
        return {
          ...line,
          badges: [
            { code: 'fushen', label: '伏妻财午', tone: 'info' },
            { code: 'xunkong_fake', label: '旬空', tone: 'warn' }
          ]
        };
      }
      return line;
    });

    const { container } = render(
      <HexagramSvgChart
        school="liuyao"
        ben={{ fullName: '雷水解', unicode: '䷧', binary: '010100' }}
        bian={{ fullName: '火水未济', unicode: '䷿', binary: '010101' }}
        hu={{ fullName: '水火既济', unicode: '䷾', binary: '101010' }}
        lines={linesWithDupFushenAndLongBadges}
        sanhe={SAMPLE_SANHE}
        onTextRefSelect={onTextRefSelect}
      />
    );

    // 1. 伏神绝不插入主干对齐轨：六行主干轨子元素结构完全一致
    const primaryTracks = Array.from(
      container.querySelectorAll<HTMLElement>('[data-line-track="primary"]')
    );
    expect(primaryTracks).toHaveLength(6);
    for (const track of primaryTracks) {
      expect(track.children).toHaveLength(5);
      expect(track.querySelector('[data-fushen-for]')).toBeNull();
    }

    const fushenBtn = container.querySelector<HTMLElement>('[data-fushen-for="2"]')!;
    expect(fushenBtn).not.toBeNull();
    expect(fushenBtn.closest('[data-line-track="annotations"]')).not.toBeNull();

    // 2. 伏神去重：存在 line.fushen 时过滤重复的 code==='fushen' 徽章，保留其他规则徽章与点击交互
    const row2 = container.querySelector<HTMLElement>('[data-line-row="2"]')!;
    expect(within(row2).getByText('伏妻财午火')).toBeInTheDocument();
    expect(within(row2).queryByText('伏妻财午')).not.toBeInTheDocument();
    expect(within(row2).getByText('旬空')).toBeInTheDocument();
    await user.click(fushenBtn);
    expect(onTextRefSelect).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'fushen', position: 2 })
    );

    // 3. 窄屏头部补充紧凑互卦信息；静爻隐藏变卦区，动爻可见且无双重红框
    expect(screen.getByText(/互卦：水火既济/)).toBeInTheDocument();
    expect(screen.getByText(/互卦：水火既济/).className).toContain('@[540px]:hidden');

    const staticChanged = container.querySelector<HTMLElement>('[data-changed-line="2"]')!;
    expect(staticChanged.className).toContain('hidden');
    expect(staticChanged.className).toContain('@[540px]:flex');
    expect(staticChanged.className).toContain('shrink-0');

    const movingChanged = container.querySelector<HTMLElement>('[data-changed-line="1"]')!;
    expect(movingChanged.className).toContain('flex');
    expect(movingChanged.className).not.toContain('hidden @[540px]');
    expect(movingChanged.className).toContain('shrink-0');
    expect(movingChanged.className).not.toContain('border-accent-primary-border');

    // 4. 中宽与超宽防碰撞：标注轨允许折行（flex-wrap + min-w-0），540px 换入第 2 行，740px 落入独立弹性第 4 列
    const row1Annotations = container.querySelector<HTMLElement>(
      '[data-line-row="1"] [data-line-track="annotations"]'
    )!;
    expect(row1Annotations.className).toContain('flex-wrap');
    expect(row1Annotations.className).toContain('min-w-0');
    expect(row1Annotations.className).not.toContain('flex-nowrap');
    expect(row1Annotations.className).toContain('@[540px]:row-start-2');
    expect(row1Annotations.className).toContain('@[740px]:col-start-4');
    expect(row1Annotations.className).toContain('@[740px]:col-end-5');
    expect(row1Annotations.className).toContain('@[740px]:row-start-1');
    expect(within(row1Annotations).getByText('回头生')).toBeInTheDocument();
    expect(within(row1Annotations).getByText('土化巳(论生不绝)')).toBeInTheDocument();
  });

  it('skips re-render when memo props are unchanged', () => {
    let fieldReads = 0;
    const ben = {
      get fullName() {
        fieldReads += 1;
        return '乾为天';
      },
      binary: '111111'
    };
    const onLineSelect = () => {};
    const { rerender } = render(
      <div data-tick={1}>
        <HexagramSvgChart
          school="liuyao"
          ben={ben}
          lines={SAMPLE_LIUYAO_LINES}
          onLineSelect={onLineSelect}
        />
      </div>
    );
    const initialReads = fieldReads;
    rerender(
      <div data-tick={2}>
        <HexagramSvgChart
          school="liuyao"
          ben={ben}
          lines={SAMPLE_LIUYAO_LINES}
          onLineSelect={onLineSelect}
        />
      </div>
    );
    rerender(
      <div data-tick={3}>
        <HexagramSvgChart
          school="liuyao"
          ben={ben}
          lines={SAMPLE_LIUYAO_LINES}
          onLineSelect={onLineSelect}
        />
      </div>
    );
    expect(fieldReads).toBe(initialReads);
  });
});
