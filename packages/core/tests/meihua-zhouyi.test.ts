import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  classifyQuestion,
  divine,
  exportChartHtml,
  getHexagramDetail,
  getMeta,
  inferCategoryFromQuestion,
  inspectQuestionClarity,
  runSelfCheck
} from '../src/divine';
import type { LineValue } from '../src/types';

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE_ROOT = join(HERE, '..');
const FORBIDDEN_MEIHUA_TERMS = ['纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'];

/**
 * 断言梅花/古筮盘面全部对外输出零命中六爻禁用词。
 * chart.aiPrompt 已废弃（CD-13），改为扫描除用户原始 question 外的整盘 JSON，覆盖面更广。
 *
 * @param chart divine() 产出的完整盘面
 * @param label 断言上下文标签
 */
function expectNoForbiddenTerms(chart: ReturnType<typeof divine>, label: string): void {
  const targets: Array<[string, string]> = [
    ['textChart', chart.textChart],
    ['chart', JSON.stringify({ ...chart, question: '' })]
  ];
  if (chart.meihua) {
    targets.push(['meihua', JSON.stringify(chart.meihua)]);
    targets.push(['diagnosis', JSON.stringify(chart.meihua.diagnosis)]);
    targets.push(['ruleIsolationNote', chart.meihua.ruleIsolationNote]);
  }
  if (chart.zhouyi) {
    targets.push(['zhouyi', JSON.stringify(chart.zhouyi)]);
    targets.push(['diagnosis', JSON.stringify(chart.zhouyi.diagnosis)]);
  }
  for (const [field, text] of targets) {
    for (const term of FORBIDDEN_MEIHUA_TERMS) {
      expect(text.includes(term), `${label}.${field} 含禁用词「${term}」`).toBe(false);
    }
  }
}

/**
 * 递归收集目录下指定扩展名的全部源码或构建文件。
 *
 * @param dir 起始目录
 * @param exts 扩展名列表
 * @returns 匹配文件路径列表
 */
function collectFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) results.push(...collectFiles(full, exts));
    else if (exts.some((ext) => entry.endsWith(ext))) results.push(full);
  }
  return results;
}

describe('@yijing/core meihua, zhouyi, helpers, html export & runtime purity', () => {
  it('门禁4.1：梅花易数体用判定、乾坤无互特例、五种生克层级、四季卦气与绝不混派校验', () => {
    const qianMoving3 = divine({
      mode: 'meihua',
      method: 'manual',
      lines: [7, 7, 9, 7, 7, 7],
      question: '测乾卦三爻动',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' }
    });
    expect(qianMoving3.hexagrams.ben.fullName).toBe('乾为天');
    expect(qianMoving3.hexagrams.bian!.fullName).toBe('天泽履');
    expect(qianMoving3.meihua!.tiPosition).toBe('upper');
    expect(qianMoving3.meihua!.yongPosition).toBe('lower');
    expect(qianMoving3.hexagrams.hu.fullName).toBe('风火家人');
    expect(qianMoving3.meihua!.huFromChanged).toBe(true);
    expect(qianMoving3.liuyao).toBeNull();
    expectNoForbiddenTerms(qianMoving3, '乾三爻动');

    const kunMoving4 = divine({
      mode: 'meihua',
      method: 'manual',
      lines: [8, 8, 8, 6, 8, 8],
      question: '测坤卦四爻动',
      ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲子' }
    });
    expect(kunMoving4.hexagrams.ben.fullName).toBe('坤为地');
    expect(kunMoving4.hexagrams.bian!.fullName).toBe('雷地豫');
    expect(kunMoving4.meihua!.tiPosition).toBe('lower');
    expect(kunMoving4.meihua!.yongPosition).toBe('upper');
    expect(kunMoving4.meihua!.huFromChanged).toBe(true);
    expect(kunMoving4.hexagrams.hu.fullName).toBe('水山蹇');
    expectNoForbiddenTerms(kunMoving4, '坤四爻动');

    const relationCases: Array<{ name: string; lines: LineValue[]; expectRel: string; expectLevel: string }> = [
      { name: '用生体(土生金)', lines: [7, 7, 7, 6, 8, 8], expectRel: '用生体', expectLevel: '大吉' },
      { name: '体用比和(金比金)', lines: [7, 7, 7, 9, 7, 7], expectRel: '体用比和', expectLevel: '次吉' },
      { name: '体克用(金克木)', lines: [7, 7, 7, 9, 8, 8], expectRel: '体克用', expectLevel: '小吉' },
      { name: '体生用(金生水)', lines: [7, 7, 7, 6, 7, 8], expectRel: '体生用', expectLevel: '小凶' },
      { name: '用克体(火克金)', lines: [7, 7, 7, 9, 8, 7], expectRel: '用克体', expectLevel: '大凶' }
    ];
    for (const rc of relationCases) {
      const r = divine({
        mode: 'meihua',
        method: 'manual',
        lines: rc.lines,
        question: rc.name,
        ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' }
      });
      expect(r.meihua!.stages.start.relation).toBe(rc.expectRel);
      expect(r.meihua!.stages.start.level).toContain(rc.expectLevel);
      expectNoForbiddenTerms(r, rc.name);
    }

    const seasonCases: Array<{ month: string; lines: LineValue[]; expectTiState: string }> = [
      { month: '寅', lines: [7, 8, 8, 9, 7, 7], expectTiState: '旺' },
      { month: '午', lines: [7, 8, 7, 9, 7, 7], expectTiState: '旺' },
      { month: '酉', lines: [7, 7, 7, 9, 8, 8], expectTiState: '旺' },
      { month: '子', lines: [8, 7, 8, 9, 7, 7], expectTiState: '旺' },
      { month: '辰', lines: [8, 8, 8, 9, 7, 7], expectTiState: '旺' },
      { month: '午', lines: [7, 7, 7, 9, 8, 8], expectTiState: '死' }
    ];
    for (const sc of seasonCases) {
      const r = divine({
        mode: 'meihua',
        method: 'manual',
        lines: sc.lines,
        question: `四季旺衰-${sc.month}月`,
        ganzhiOverride: { monthBranch: sc.month, dayGanZhi: '甲子' }
      });
      expect(r.meihua!.seasonalQi.tiStrength).toBe(sc.expectTiState);
      expectNoForbiddenTerms(r, `四季旺衰-${sc.month}月`);
    }
  });

  it('门禁4.2：周易古筮朱熹《易学启蒙》0~6爻七种变爻分支全覆盖校验', () => {
    const c0 = divine({ mode: 'zhouyi', method: 'manual', lines: [7, 7, 7, 7, 7, 7], question: '0变' });
    expect(c0.zhouyi!.movingCount).toBe(0);
    expect(JSON.stringify(c0.zhouyi)).toContain('元，亨，利，贞');

    const c1 = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 7, 7, 7, 7, 7], question: '1变' });
    expect(c1.zhouyi!.movingCount).toBe(1);
    expect(JSON.stringify(c1.zhouyi)).toContain('潜龙，勿用');

    const c2 = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 7, 7, 7, 9, 7], question: '2变' });
    expect(c2.zhouyi!.movingCount).toBe(2);
    expect(c2.zhouyi!.primaryTexts[0].position).toBe(5);
    expect(c2.zhouyi!.primaryTexts[0].text).toContain('飞龙在天');

    const c3Front = divine({ mode: 'zhouyi', method: 'manual', lines: [7, 7, 7, 9, 9, 9], question: '3变前十卦乾之泰' });
    expect(c3Front.zhouyi!.movingCount).toBe(3);
    expect(c3Front.zhouyi!.isFirstTen).toBe(true);
    expect(c3Front.zhouyi!.primaryTexts[0].hexagramName).toBe('乾为天');

    const c3Back = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 9, 9, 7, 7, 7], question: '3变后十卦乾之否' });
    expect(c3Back.zhouyi!.movingCount).toBe(3);
    expect(c3Back.zhouyi!.isFirstTen).toBe(false);
    expect(c3Back.zhouyi!.primaryTexts[0].hexagramName).toBe('天地否');

    const c4 = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 7, 9, 9, 7, 9], question: '4变' });
    expect(c4.zhouyi!.movingCount).toBe(4);
    expect(c4.zhouyi!.primaryTexts[0].position).toBe(2);
    expect(c4.zhouyi!.secondaryTexts[0].position).toBe(5);
    expect(c4.zhouyi!.bianPositionAnalysis).toHaveLength(6);
    expect(c4.zhouyi!.bianPositionAnalysis![1].yinYang).toBe('阳');
    expect(c4.zhouyi!.bianPositionAnalysis![1].dezhong).toBe(true);
    expect(c4.zhouyi!.bianPositionAnalysis![1].dangwei).toBe(false);
    expect(c4.zhouyi!.diagnosis.evidenceChain[1].title).toContain('之卦爻位格局');
    expect(c4.zhouyi!.diagnosis.evidenceChain[1].detail).toContain('之卦');

    const c5 = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 9, 7, 9, 9, 9], question: '5变' });
    expect(c5.zhouyi!.movingCount).toBe(5);
    expect(c5.zhouyi!.primaryTexts[0].position).toBe(3);
    expect(c5.zhouyi!.bianPositionAnalysis).toHaveLength(6);
    expect(c5.zhouyi!.bianPositionAnalysis![2].yinYang).toBe('阳');
    expect(c5.zhouyi!.bianPositionAnalysis![2].dangwei).toBe(true);
    expect(c5.zhouyi!.bianPositionAnalysis![2].zhengying).toBe(true);
    expect(c5.zhouyi!.diagnosis.evidenceChain[1].title).toContain('之卦爻位格局');
    expect(c5.zhouyi!.diagnosis.evidenceChain[1].detail).toContain('之卦');

    expect(c0.zhouyi!.bianPositionAnalysis).toBeUndefined();
    expect(c1.zhouyi!.bianPositionAnalysis).toHaveLength(6);
    expect(c1.zhouyi!.diagnosis.evidenceChain[1].title).not.toContain('之卦');

    const c6Qian = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 9, 9, 9, 9, 9], question: '乾6变用九' });
    expect(c6Qian.zhouyi!.primaryTexts[0].text).toContain('见群龙无首');

    const c6Kun = divine({ mode: 'zhouyi', method: 'manual', lines: [6, 6, 6, 6, 6, 6], question: '坤6变用六' });
    expect(c6Kun.zhouyi!.primaryTexts[0].text).toContain('利永贞');

    const c6Kan = divine({ mode: 'zhouyi', method: 'manual', lines: [6, 9, 6, 6, 9, 6], question: '坎6变离' });
    expect(c6Kan.hexagrams.ben.fullName).toBe('坎为水');
    expect(c6Kan.hexagrams.bian!.fullName).toBe('离为火');
    expect(c6Kan.zhouyi!.primaryTexts[0].hexagramName).toBe('离为火');
    expect(c6Kan.zhouyi!.primaryTexts[0].text).toContain('利贞，亨。畜牝牛，吉');

    for (const [label, chart] of [
      ['0变', c0], ['1变', c1], ['2变', c2], ['3变前十', c3Front], ['3变后十', c3Back],
      ['4变', c4], ['5变', c5], ['乾6变用九', c6Qian], ['坤6变用六', c6Kun], ['坎6变离', c6Kan]
    ] as const) {
      expectNoForbiddenTerms(chart, `古筮-${label}`);
    }
  });

  it('divine 显式 lines 优先：coins/dayan 不再丢弃重摇，并如实记为 manual', () => {
    const lines = [9, 7, 8, 7, 9, 8];
    for (const method of ['coins', 'dayan'] as const) {
      const chart = divine({ mode: 'liuyao', method, lines, seed: 'lines-priority-seed' });
      expect(chart.casting.lines).toEqual(lines);
      expect(chart.method).toBe('manual');
      expect(chart.casting.method).toBe('manual');
    }
    const stringLines = divine({ mode: 'liuyao', method: 'coins', lines: '9,7,8,7,9,8' });
    expect(stringLines.casting.lines).toEqual(lines);

    const coins = divine({ mode: 'liuyao', method: 'coins', seed: 'lines-priority-seed' });
    expect(coins.casting.method).toBe('coins');
    expect(coins.method).toBe('coins');
    const dayan = divine({ mode: 'zhouyi', method: 'dayan', seed: 'lines-priority-seed' });
    expect(dayan.casting.method).toBe('dayan');
    expect(dayan.method).toBe('dayan');
  });

  it('分类识别、问事清晰度、元数据、单卦详情、HTML XSS 防护与全链路 runSelfCheck', () => {
    expect(classifyQuestion('今年考研能否顺利上岸').categoryId).toBe('exam');
    expect(inferCategoryFromQuestion('男占感情能否复合')).toBe('marriage_male');
    expect(inspectQuestionClarity('算一卦').isTooVague).toBe(true);
    expect(inspectQuestionClarity('测今年事业顺便问一下买房').hasMultipleTopics).toBe(true);

    const meta = getMeta();
    expect(meta.hexagramsSummary).toHaveLength(64);
    expect(meta.trigrams).toHaveLength(8);
    expect(meta.modes.map((m) => m.id)).toEqual(['liuyao', 'meihua', 'zhouyi']);
    for (const modeId of ['meihua', 'zhouyi'] as const) {
      const modeText = JSON.stringify(meta.modes.find((m) => m.id === modeId));
      for (const term of FORBIDDEN_MEIHUA_TERMS) {
        expect(modeText.includes(term), `getMeta().modes.${modeId} 含禁用词「${term}」`).toBe(false);
      }
    }

    const jian = getHexagramDetail('水山蹇');
    expect(jian.number).toBe(39);
    expect(jian.staticNajia).toHaveLength(6);
    expect(() => getHexagramDetail('不存在卦')).toThrow();

    const rawChart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 7, 8, 7],
      question: '导出转义检查',
      category: 'career'
    });
    const clonedChart = structuredClone(rawChart);
    clonedChart.hexagrams.ben.unicode = '<img src=x onerror=alert(1)>';
    clonedChart.liuyao!.lines[0].symbol = '<img src=x onerror=alert(2)>';
    clonedChart.liuyao!.lines[0].badges = [{ code: 'x', label: 'x', tone: 'x" onmouseover="alert(3)' }];

    const html = exportChartHtml(clonedChart);
    expect(html.includes('<img src=x onerror=alert')).toBe(false);
    expect(html.includes('onmouseover="alert')).toBe(false);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toMatch(/http-equiv="Content-Security-Policy"/);

    const selfCheck = runSelfCheck();
    expect(selfCheck.ok).toBe(true);
    expect(selfCheck.failed).toBe(0);
    expect(selfCheck.passed).toBe(selfCheck.total);
  });

  it('运行时纯净度门禁：零外部依赖、零 node:* 运行时导入、顶层函数 100% JSDoc 覆盖', () => {
    const pkg = JSON.parse(readFileSync(join(CORE_ROOT, 'package.json'), 'utf8'));
    expect(pkg.dependencies ?? {}).toEqual({});

    const nodeImportRe = /\bfrom\s+['"]node:|require\(\s*['"]node:|import\(\s*['"]node:/;
    const srcFiles = collectFiles(join(CORE_ROOT, 'src'), ['.ts']);
    expect(srcFiles.length).toBeGreaterThan(0);

    const missingJsdoc: string[] = [];
    for (const file of srcFiles) {
      const content = readFileSync(file, 'utf8');
      expect(nodeImportRe.test(content), `src 文件严禁导入 node:*: ${file}`).toBe(false);

      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+\w+\s*[<(]/.test(line)) {
          // 跳过 TypeScript 函数重载签名，仅检查主实现或前一行（若上一行也是重载签名则回溯至第一条重载）
          let targetIdx = i;
          while (
            targetIdx > 0
            && /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+\w+\s*[<(].*;\s*$/.test(lines[targetIdx - 1])
          ) {
            targetIdx--;
          }
          let j = targetIdx - 1;
          while (j >= 0 && lines[j].trim() === '') j--;
          const hasEnd = j >= 0 && lines[j].trim().endsWith('*/');
          let hasStart = false;
          if (hasEnd) {
            for (let k = j; k >= 0; k--) {
              if (lines[k].trim().startsWith('/**')) {
                hasStart = true;
                break;
              }
              if (lines[k].trim().startsWith('/*') && !lines[k].trim().startsWith('/**')) break;
            }
          }
          if (!hasStart) missingJsdoc.push(`${file}:${i + 1} -> ${line.trim()}`);
        }
      }
    }
    expect(missingJsdoc).toEqual([]);

    const distFiles = collectFiles(join(CORE_ROOT, 'dist'), ['.js']);
    expect(distFiles.length).toBeGreaterThan(0);
    for (const file of distFiles) {
      const content = readFileSync(file, 'utf8');
      expect(nodeImportRe.test(content), `dist 构建产物严禁含 node:*: ${file}`).toBe(false);
    }
  });
});
