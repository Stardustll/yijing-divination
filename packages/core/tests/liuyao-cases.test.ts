import { describe, expect, it } from 'vitest';
import ganzhiData from '../src/data/ganzhi-rules.json';
import hexagramsData from '../src/data/hexagrams.json';
import trigramsData from '../src/data/trigrams.json';
import { divine } from '../src/divine';
import type { GanzhiRulesData, HexagramData, LineValue, TrigramData } from '../src/types';

const HEXAGRAMS = hexagramsData as unknown as HexagramData[];
const TRIGRAMS = trigramsData as unknown as TrigramData[];
const GANZHI = ganzhiData as unknown as GanzhiRulesData;

/**
 * 归一化腾蛇/螣蛇异体字以便断言。
 *
 * @param name 六神名称
 * @returns 统一写法
 */
function normShen(name: string): string {
  return name === '螣蛇' ? '腾蛇' : name;
}

/**
 * 从二进制字符串构造静卦或指定动爻（1-based）的 6 爻值数组。
 *
 * @param binary 6位自下而上二进制
 * @param movingPositions 1-based 动爻位列表
 * @returns 长度 6 的爻值数组
 */
function linesFromBinary(binary: string, movingPositions: number[] = []): LineValue[] {
  const movingSet = new Set(movingPositions);
  return [...binary].map((bit, idx) => {
    const pos = idx + 1;
    if (bit === '1') return movingSet.has(pos) ? 9 : 7;
    return movingSet.has(pos) ? 6 : 8;
  });
}

describe('@yijing/core liuyao classical cases & invariants', () => {
  it('门禁3.1：全64卦自动装卦硬性不变量（八宫世应、纳甲、变爻本宫六亲、10六冲/8六合、水土长生于申）', () => {
    const trigramByBinary = new Map(TRIGRAMS.map((t) => [t.binary, t]));
    const branchElement = new Map(GANZHI.earthlyBranches.map((b) => [b.name, b.element]));
    let liuchongCount = 0;
    let liuheCount = 0;
    const palaceCounts: Record<string, number> = {};

    for (const hex of HEXAGRAMS) {
      const res = divine({
        mode: 'liuyao',
        method: 'manual',
        lines: linesFromBinary(hex.binary, [1]),
        question: '全64卦不变量检验',
        category: 'wealth',
        ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲子' }
      });
      const ly = res.liuyao!;
      expect(ly.palace).toBe(hex.palace);
      expect(ly.shiLine).toBe(hex.shiLine);
      expect(ly.yingLine).toBe(hex.yingLine);
      expect(Math.abs(ly.shiLine - ly.yingLine)).toBe(3);

      palaceCounts[ly.palace] = (palaceCounts[ly.palace] || 0) + 1;
      if (ly.patterns.isLiuchong) liuchongCount++;
      if (ly.patterns.isLiuhe) liuheCount++;

      const lowerTri = trigramByBinary.get(hex.binary.slice(0, 3))!;
      const upperTri = trigramByBinary.get(hex.binary.slice(3, 6))!;
      const expectedStems = [
        lowerTri.najia.innerStem, lowerTri.najia.innerStem, lowerTri.najia.innerStem,
        upperTri.najia.outerStem, upperTri.najia.outerStem, upperTri.najia.outerStem
      ];
      const expectedBranches = [...lowerTri.najia.innerBranches, ...upperTri.najia.outerBranches];

      expect(ly.lines).toHaveLength(6);
      for (let i = 0; i < 6; i++) {
        expect(ly.lines[i].position).toBe(i + 1);
        expect(ly.lines[i].stem).toBe(expectedStems[i]);
        expect(ly.lines[i].branch).toBe(expectedBranches[i]);
        const expectedLq = GANZHI.wuxing.matrix[hex.palaceElement][branchElement.get(expectedBranches[i])!].liuqin;
        expect(ly.lines[i].liuqin).toBe(expectedLq);
      }

      const line1 = ly.lines[0];
      const changedBranchElem = branchElement.get(line1.changed!.branch)!;
      const expectedChangedLq = GANZHI.wuxing.matrix[hex.palaceElement][changedBranchElem].liuqin;
      expect(line1.changed!.liuqin).toBe(expectedChangedLq);
    }

    expect(Object.keys(palaceCounts)).toHaveLength(8);
    for (const cnt of Object.values(palaceCounts)) {
      expect(cnt).toBe(8);
    }
    expect(liuchongCount).toBe(10);
    expect(liuheCount).toBe(8);
    expect(GANZHI.twelveChangsheng.byElement['土']['长生']).toBe('申');

    const soilExpect: Array<[string, string]> = [
      ['甲申', '长生'],
      ['甲子', '帝旺'],
      ['甲辰', '墓'],
      ['丁巳', '绝']
    ];
    for (const [dayGanZhi, stage] of soilExpect) {
      const r = divine({
        mode: 'liuyao',
        method: 'manual',
        lines: [7, 7, 7, 7, 7, 7],
        question: '水土长生检验',
        ganzhiOverride: { monthBranch: '寅', dayGanZhi }
      });
      const soilLine = r.liuyao!.lines.find((l) => l.element === '土')!;
      expect(soilLine.dayChangsheng).toBe(stage);
    }

    const stemStarts: Array<[string, string]> = [
      ['甲子', '青龙'], ['乙丑', '青龙'], ['丙寅', '朱雀'], ['丁卯', '朱雀'], ['戊辰', '勾陈'],
      ['己巳', '腾蛇'], ['庚午', '白虎'], ['辛未', '白虎'], ['壬申', '玄武'], ['癸酉', '玄武']
    ];
    for (const [dayGanZhi, startShen] of stemStarts) {
      const r = divine({
        mode: 'liuyao',
        method: 'manual',
        lines: [7, 7, 7, 7, 7, 7],
        question: '十干六神校验',
        ganzhiOverride: { monthBranch: '寅', dayGanZhi }
      });
      expect(normShen(r.liuyao!.lines[0].liushen)).toBe(startShen);
    }
  });

  it('门禁3.2：古例1《增删卜易·日辰章》申月戊午日 天山遁变天风姤（回头克）', () => {
    const res = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('001111', [2]),
      question: '自占病',
      category: 'health',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }
    });
    const ly = res.liuyao!;
    expect(res.hexagrams.ben.fullName).toBe('天山遁');
    expect(res.hexagrams.bian!.fullName).toBe('天风姤');
    expect(ly.palace).toBe('乾');
    expect(ly.shiLine).toBe(2);
    expect(ly.yingLine).toBe(5);
    expect(res.calendar.xunkong).toEqual(['子', '丑']);
    expect(normShen(ly.lines[0].liushen)).toBe('勾陈');
    expect(normShen(ly.lines[1].liushen)).toBe('腾蛇');
    expect(ly.lines[1].branch).toBe('午');
    expect(ly.lines[1].liuqin).toBe('官鬼');
    expect(ly.lines[1].changed!.stem).toBe('辛');
    expect(ly.lines[1].changed!.branch).toBe('亥');
    expect(ly.lines[1].changed!.liuqin).toBe('子孙');
    expect(ly.lines[1].relations!.huitouke).toBe(true);
    expect(ly.lines[1].fushen!.liuqin).toBe('妻财');
    expect(ly.lines[1].fushen!.branch).toBe('寅');
  });

  it('门禁3.3：古例2《增删卜易·用神章》辰月戊申日 乾为天变风天小畜（六冲·暗动·动化合）', () => {
    const res = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('111111', [4]),
      question: '占父近病',
      category: 'health',
      ganzhiOverride: { monthBranch: '辰', dayGanZhi: '戊申' }
    });
    const ly = res.liuyao!;
    expect(res.hexagrams.ben.fullName).toBe('乾为天');
    expect(res.hexagrams.bian!.fullName).toBe('风天小畜');
    expect(ly.patterns.isLiuchong).toBe(true);
    expect(ly.shiLine).toBe(6);
    expect(ly.yingLine).toBe(3);
    expect(res.calendar.xunkong).toEqual(['寅', '卯']);
    expect(ly.lines[5].isYuepo).toBe(true);
    expect(ly.lines[3].changed!.branch).toBe('未');
    expect(ly.lines[3].changed!.liuqin).toBe('父母');
    expect(ly.lines[3].relations!.huahe).toBe(true);
    expect(ly.lines[1].isXunkong).toBe(true);
    expect(ly.lines[1].isAndong).toBe(true);
  });

  it('门禁3.4：古例3《增删卜易·衰旺章》酉月辛亥日 兑为泽变雷水解（化退·化空·回头生）', () => {
    const res = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('110110', [1, 5]),
      question: '占谒贵求财',
      category: 'wealth',
      ganzhiOverride: { monthBranch: '酉', dayGanZhi: '辛亥' }
    });
    const ly = res.liuyao!;
    expect(res.hexagrams.ben.fullName).toBe('兑为泽');
    expect(res.hexagrams.bian!.fullName).toBe('雷水解');
    expect(ly.patterns.isLiuchong).toBe(true);
    expect(res.calendar.xunkong).toEqual(['寅', '卯']);
    expect(normShen(ly.lines[0].liushen)).toBe('白虎');
    expect(ly.lines[4].branch).toBe('酉');
    expect(ly.lines[4].changed!.branch).toBe('申');
    expect(ly.lines[4].relations!.huatui).toBe(true);
    expect(ly.lines[1].isXunkong).toBe(true);
    expect(ly.lines[1].isYuepo).toBe(true);
    expect(ly.lines[0].changed!.branch).toBe('寅');
    expect(ly.lines[0].changed!.liuqin).toBe('妻财');
    expect(ly.lines[0].relations!.huakong).toBe(true);
    expect(ly.lines[0].relations!.huitousheng).toBe(true);
  });

  it('门禁3.5：古例4《增删卜易·乡试会试章》卯月甲申日 艮为山变风雷益（三合财局·暗动）', () => {
    const res = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('001001', [1, 3, 5]),
      question: '占会试功名',
      category: 'exam',
      ganzhiOverride: { monthBranch: '卯', dayGanZhi: '甲申' }
    });
    const ly = res.liuyao!;
    expect(res.hexagrams.ben.fullName).toBe('艮为山');
    expect(res.hexagrams.bian!.fullName).toBe('风雷益');
    expect(normShen(ly.lines[0].liushen)).toBe('青龙');
    expect(ly.lines[5].branch).toBe('寅');
    expect(ly.lines[5].isAndong).toBe(true);
    const waterSanhe = ly.sanhe.find((s) => s.element === '水' && s.branches.join('') === '申子辰');
    expect(waterSanhe).toBeDefined();
    expect(waterSanhe!.liuqin).toBe('妻财');
    expect(waterSanhe!.feedsShi).toBe(true);
  });

  it('门禁3.6：古例5《增删卜易·婚姻章》子月癸酉日 雷风恒变火风鼎（癸日初爻玄武·空动回头生）', () => {
    const res = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('011100', [6]),
      question: '自占婚',
      category: 'marriage_male',
      ganzhiOverride: { monthBranch: '子', dayGanZhi: '癸酉' }
    });
    const ly = res.liuyao!;
    expect(res.hexagrams.ben.fullName).toBe('雷风恒');
    expect(res.hexagrams.bian!.fullName).toBe('火风鼎');
    expect(ly.palace).toBe('震');
    expect(ly.shiLine).toBe(3);
    expect(ly.yingLine).toBe(6);
    expect(res.calendar.xunkong).toEqual(['戌', '亥']);
    expect(normShen(ly.lines[0].liushen)).toBe('玄武');
    expect(ly.lines[5].isXunkong).toBe(true);
    expect(ly.lines[5].changed!.branch).toBe('巳');
    expect(ly.lines[5].changed!.liuqin).toBe('子孙');
    expect(ly.lines[5].relations!.huitousheng).toBe(true);
    expect(ly.lines[1].fushen!.liuqin).toBe('兄弟');
    expect(ly.lines[1].fushen!.branch).toBe('寅');
  });

  it('门禁3.7：古例6《卜筮正宗·十八问答第九问》辰月丁巳日 水山蹇静卦（本宫伏神冲飞泄气）', () => {
    const res = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('001010', []),
      question: '占逃仆',
      category: 'missing',
      ganzhiOverride: { monthBranch: '辰', dayGanZhi: '丁巳' }
    });
    const ly = res.liuyao!;
    expect(res.hexagrams.ben.fullName).toBe('水山蹇');
    expect(ly.palace).toBe('兑');
    expect(ly.shiLine).toBe(4);
    expect(ly.yingLine).toBe(1);
    expect(res.calendar.xunkong).toEqual(['子', '丑']);
    expect(normShen(ly.lines[0].liushen)).toBe('朱雀');
    expect(ly.lines[4].isYuepo).toBe(true);
    expect(ly.lines[1].branch).toBe('午');
    expect(ly.lines[1].fushen!.liuqin).toBe('妻财');
    expect(ly.lines[1].fushen!.stem).toBe('丁');
    expect(ly.lines[1].fushen!.branch).toBe('卯');
    expect(ly.lines[1].fushen!.relationToFei).toContain('伏生飞');
    expect(ly.diagnosis.yongshen.primaryRole).toBe('妻财');
    expect(ly.diagnosis.yongshen.fromFushen).toBe(true);
  });

  it('策略精度：独动休囚不可自扶、贪生忘克通关、失效减力忌神、贪合忘克与世衰警示', () => {
    const dunChart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('001111', [2]),
      question: '验证独动休囚爻不可自生自扶',
      category: 'career',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲申' }
    });
    expect(dunChart.liuyao!.lines[1].isStrong).toBe(false);

    const passChart = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('110110', [1, 2]),
      question: '今年考试能否上岸',
      category: 'exam',
      ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲戌' }
    });
    const evTitles = passChart.liuyao!.diagnosis.evidenceChain.map((e) => e.title);
    expect(evTitles.some((t) => t.includes('贪生忘克（通关）'))).toBe(true);
    expect(evTitles.some((t) => t.includes('忌神发动克用'))).toBe(false);

    const weakJishen = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('110110', [2, 3]),
      question: '月破忌神检验',
      category: 'exam',
      ganzhiOverride: { monthBranch: '酉', dayGanZhi: '甲子' }
    });
    expect(weakJishen.liuyao!.diagnosis.evidenceChain.some((e) => e.title.includes('失效减力忌神'))).toBe(true);

    const boundJishen = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('101111', [4]),
      question: '忌神贪合忘克检验',
      category: 'wealth',
      ganzhiOverride: { monthBranch: '巳', dayGanZhi: '甲子' }
    });
    expect(boundJishen.liuyao!.diagnosis.evidenceChain.some((e) => e.title.includes('忌神贪合忘克'))).toBe(true);

    const shiBroken = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary('110110', []),
      question: '财旺世破检验',
      category: 'wealth',
      ganzhiOverride: { monthBranch: '丑', dayGanZhi: '甲寅' }
    });
    expect(shiBroken.liuyao!.diagnosis.evidenceChain.some((e) => e.title.includes('世衰难胜用神'))).toBe(true);
  });
});
