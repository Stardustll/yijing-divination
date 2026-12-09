import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { divine } from '../src/core/divine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(HERE, '..', 'src', 'data');
const HEXAGRAMS = JSON.parse(readFileSync(join(DATA_DIR, 'hexagrams.json'), 'utf8'));
const TRIGRAMS = JSON.parse(readFileSync(join(DATA_DIR, 'trigrams.json'), 'utf8'));
const GANZHI = JSON.parse(readFileSync(join(DATA_DIR, 'ganzhi-rules.json'), 'utf8'));

/**
 * 归一化腾蛇/螣蛇异体字以便断言。
 * @param {string} name 六神名称
 * @returns {string} 统一写法
 */
function normShen(name) {
  return name === '螣蛇' ? '腾蛇' : name;
}

/**
 * 从二进制字符串构造静卦或指定动爻（1-based）的 6 爻值数组。
 * @param {string} binary 6位自下而上二进制
 * @param {number[]} [movingPositions=[]] 1-based 动爻位列表
 * @returns {number[]} 长度 6 的爻值数组
 */
function linesFromBinary(binary, movingPositions = []) {
  const movingSet = new Set(movingPositions);
  return [...binary].map((bit, idx) => {
    const pos = idx + 1;
    if (bit === '1') return movingSet.has(pos) ? 9 : 7;
    return movingSet.has(pos) ? 6 : 8;
  });
}

test('门禁3.1：全64卦自动装卦硬性不变量（八宫世应、纳甲、变爻本宫六亲、10六冲/8六合、水土长生于申）', () => {
  const trigramByBinary = new Map(TRIGRAMS.map((t) => [t.binary, t]));
  const branchElement = new Map(GANZHI.earthlyBranches.map((b) => [b.name, b.element]));
  let liuchongCount = 0;
  let liuheCount = 0;
  const palaceCounts = {};

  for (const hex of HEXAGRAMS) {
    const res = divine({
      mode: 'liuyao',
      method: 'manual',
      lines: linesFromBinary(hex.binary, [1]),
      question: '全64卦不变量检验',
      category: 'wealth',
      ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲子' }
    });
    const ly = res.liuyao;
    assert.equal(ly.palace, hex.palace, `${hex.fullName} 所属八宫不一致`);
    assert.equal(ly.shiLine, hex.shiLine, `${hex.fullName} 世爻位不一致`);
    assert.equal(ly.yingLine, hex.yingLine, `${hex.fullName} 应爻位不一致`);
    assert.equal(Math.abs(ly.shiLine - ly.yingLine), 3, `${hex.fullName} 世应相隔必须为3`);

    palaceCounts[ly.palace] = (palaceCounts[ly.palace] || 0) + 1;
    if (ly.patterns.isLiuchong) liuchongCount++;
    if (ly.patterns.isLiuhe) liuheCount++;

    const lowerTri = trigramByBinary.get(hex.binary.slice(0, 3));
    const upperTri = trigramByBinary.get(hex.binary.slice(3, 6));
    const expectedStems = [
      lowerTri.najia.innerStem, lowerTri.najia.innerStem, lowerTri.najia.innerStem,
      upperTri.najia.outerStem, upperTri.najia.outerStem, upperTri.najia.outerStem
    ];
    const expectedBranches = [...lowerTri.najia.innerBranches, ...upperTri.najia.outerBranches];

    assert.equal(ly.lines.length, 6);
    for (let i = 0; i < 6; i++) {
      assert.equal(ly.lines[i].position, i + 1);
      assert.equal(ly.lines[i].stem, expectedStems[i], `${hex.fullName} 第${i + 1}爻纳干错误`);
      assert.equal(ly.lines[i].branch, expectedBranches[i], `${hex.fullName} 第${i + 1}爻纳支错误`);
      const expectedLq = GANZHI.wuxing.matrix[hex.palaceElement][branchElement.get(expectedBranches[i])].liuqin;
      assert.equal(ly.lines[i].liuqin, expectedLq, `${hex.fullName} 第${i + 1}爻六亲错误`);
    }

    const line1 = ly.lines[0];
    const changedBranchElem = branchElement.get(line1.changed.branch);
    const expectedChangedLq = GANZHI.wuxing.matrix[hex.palaceElement][changedBranchElem].liuqin;
    assert.equal(
      line1.changed.liuqin,
      expectedChangedLq,
      `${hex.fullName} 变爻六亲必须依本卦本宫(${hex.palaceElement})计算`
    );
  }

  assert.equal(Object.keys(palaceCounts).length, 8);
  for (const [palace, cnt] of Object.entries(palaceCounts)) {
    assert.equal(cnt, 8, `${palace}宫卦数必须严格为8`);
  }
  assert.equal(liuchongCount, 10, '64卦中六冲卦必须严格为10卦');
  assert.equal(liuheCount, 8, '64卦中六合卦必须严格为8卦');
  assert.equal(GANZHI.twelveChangsheng.byElement['土']['长生'], '申', '六爻正统必须采用水土共长生于申');

  const soilExpect = [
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
    const soilLine = r.liuyao.lines.find((l) => l.element === '土');
    assert.equal(soilLine.dayChangsheng, stage, `土爻在 ${dayGanZhi} 日十二长生应为 ${stage}`);
  }

  const stemStarts = [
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
    assert.equal(normShen(r.liuyao.lines[0].liushen), startShen, `${dayGanZhi} 日初爻六神应为 ${startShen}`);
  }
});

test('门禁3.2：古例1《增删卜易·日辰章》申月戊午日 天山遁变天风姤（回头克）', () => {
  const res = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001111', [2]),
    question: '自占病',
    category: 'health',
    ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }
  });
  const ly = res.liuyao;
  assert.equal(res.hexagrams.ben.fullName, '天山遁');
  assert.equal(res.hexagrams.bian.fullName, '天风姤');
  assert.equal(ly.palace, '乾');
  assert.equal(ly.shiLine, 2);
  assert.equal(ly.yingLine, 5);
  assert.deepEqual(res.calendar.xunkong, ['子', '丑']);
  assert.equal(normShen(ly.lines[0].liushen), '勾陈');
  assert.equal(normShen(ly.lines[1].liushen), '腾蛇');
  assert.equal(ly.lines[1].branch, '午');
  assert.equal(ly.lines[1].liuqin, '官鬼');
  assert.equal(ly.lines[1].changed.stem, '辛');
  assert.equal(ly.lines[1].changed.branch, '亥');
  assert.equal(ly.lines[1].changed.liuqin, '子孙', '乾宫金生亥水，变爻必须为子孙');
  assert.equal(ly.lines[1].relations.huitouke, true, '二爻午火动化亥水必须标记回头克');
  assert.equal(ly.lines[1].fushen.liuqin, '妻财');
  assert.equal(ly.lines[1].fushen.branch, '寅');
});

test('门禁3.3：古例2《增删卜易·用神章》辰月戊申日 乾为天变风天小畜（六冲·暗动·动化合）', () => {
  const res = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('111111', [4]),
    question: '占父近病',
    category: 'health',
    ganzhiOverride: { monthBranch: '辰', dayGanZhi: '戊申' }
  });
  const ly = res.liuyao;
  assert.equal(res.hexagrams.ben.fullName, '乾为天');
  assert.equal(res.hexagrams.bian.fullName, '风天小畜');
  assert.equal(ly.patterns.isLiuchong, true);
  assert.equal(ly.shiLine, 6);
  assert.equal(ly.yingLine, 3);
  assert.deepEqual(res.calendar.xunkong, ['寅', '卯']);
  assert.equal(ly.lines[5].isYuepo, true, '六爻戌土辰月必月破');
  assert.equal(ly.lines[3].changed.branch, '未');
  assert.equal(ly.lines[3].changed.liuqin, '父母', '四爻变未土必须按乾金宫装为父母，绝非巽宫妻财');
  assert.equal(ly.lines[3].relations.huahe, true, '四爻午化未必须标记化合');
  assert.equal(ly.lines[1].isXunkong, true, '二爻寅木戊申日必旬空');
  assert.equal(ly.lines[1].isAndong, true, '二爻寅木辰月有余气遭申日冲应标记暗动');
});

test('门禁3.4：古例3《增删卜易·衰旺章》酉月辛亥日 兑为泽变雷水解（化退·化空·回头生）', () => {
  const res = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('110110', [1, 5]),
    question: '占谒贵求财',
    category: 'wealth',
    ganzhiOverride: { monthBranch: '酉', dayGanZhi: '辛亥' }
  });
  const ly = res.liuyao;
  assert.equal(res.hexagrams.ben.fullName, '兑为泽');
  assert.equal(res.hexagrams.bian.fullName, '雷水解');
  assert.equal(ly.patterns.isLiuchong, true);
  assert.deepEqual(res.calendar.xunkong, ['寅', '卯']);
  assert.equal(normShen(ly.lines[0].liushen), '白虎');
  assert.equal(ly.lines[4].branch, '酉');
  assert.equal(ly.lines[4].changed.branch, '申');
  assert.equal(ly.lines[4].relations.huatui, true, '五爻酉化申必须标记化退神');
  assert.equal(ly.lines[1].isXunkong, true);
  assert.equal(ly.lines[1].isYuepo, true);
  assert.equal(ly.lines[0].changed.branch, '寅');
  assert.equal(ly.lines[0].changed.liuqin, '妻财');
  assert.equal(ly.lines[0].relations.huakong, true, '初爻化寅木在辛亥日必标记化空');
  assert.equal(ly.lines[0].relations.huitousheng, true, '初爻巳火化寅木必标记回头生');
});

test('门禁3.5：古例4《增删卜易·乡试会试章》卯月甲申日 艮为山变风雷益（三合财局·暗动）', () => {
  const res = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001001', [1, 3, 5]),
    question: '占会试功名',
    category: 'exam',
    ganzhiOverride: { monthBranch: '卯', dayGanZhi: '甲申' }
  });
  const ly = res.liuyao;
  assert.equal(res.hexagrams.ben.fullName, '艮为山');
  assert.equal(res.hexagrams.bian.fullName, '风雷益');
  assert.equal(normShen(ly.lines[0].liushen), '青龙');
  assert.equal(ly.lines[5].branch, '寅');
  assert.equal(ly.lines[5].isAndong, true, '六爻寅木卯月旺相遭申日冲必须标记暗动');
  const waterSanhe = ly.sanhe.find((s) => s.element === '水' && s.branches.join('') === '申子辰');
  assert.ok(waterSanhe, '初辰三申五子三爻同动必须识别申子辰三合水局');
  assert.equal(waterSanhe.liuqin, '妻财', '艮土宫水为妻财，必成三合妻财局');
  assert.equal(waterSanhe.feedsShi, true, '申子辰水局必生世爻寅木');
});

test('门禁3.6：古例5《增删卜易·婚姻章》子月癸酉日 雷风恒变火风鼎（癸日初爻玄武·空动回头生）', () => {
  const res = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('011100', [6]),
    question: '自占婚',
    category: 'marriage_male',
    ganzhiOverride: { monthBranch: '子', dayGanZhi: '癸酉' }
  });
  const ly = res.liuyao;
  assert.equal(res.hexagrams.ben.fullName, '雷风恒');
  assert.equal(res.hexagrams.bian.fullName, '火风鼎');
  assert.equal(ly.palace, '震');
  assert.equal(ly.shiLine, 3);
  assert.equal(ly.yingLine, 6);
  assert.deepEqual(res.calendar.xunkong, ['戌', '亥']);
  assert.equal(normShen(ly.lines[0].liushen), '玄武', '癸日初爻必须起玄武');
  assert.equal(ly.lines[5].isXunkong, true);
  assert.equal(ly.lines[5].changed.branch, '巳');
  assert.equal(ly.lines[5].changed.liuqin, '子孙');
  assert.equal(ly.lines[5].relations.huitousheng, true, '上爻戌土动化巳火必须标记回头生');
  assert.equal(ly.lines[1].fushen.liuqin, '兄弟');
  assert.equal(ly.lines[1].fushen.branch, '寅');
});

test('门禁3.7：古例6《卜筮正宗·十八问答第九问》辰月丁巳日 水山蹇静卦（本宫伏神冲飞泄气）', () => {
  const res = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: linesFromBinary('001010', []),
    question: '占逃仆',
    category: 'missing',
    ganzhiOverride: { monthBranch: '辰', dayGanZhi: '丁巳' }
  });
  const ly = res.liuyao;
  assert.equal(res.hexagrams.ben.fullName, '水山蹇');
  assert.equal(ly.palace, '兑');
  assert.equal(ly.shiLine, 4);
  assert.equal(ly.yingLine, 1);
  assert.deepEqual(res.calendar.xunkong, ['子', '丑']);
  assert.equal(normShen(ly.lines[0].liushen), '朱雀');
  assert.equal(ly.lines[4].isYuepo, true, '五爻戌土辰月必月破');
  assert.equal(ly.lines[1].branch, '午');
  assert.equal(ly.lines[1].fushen.liuqin, '妻财', '水山蹇缺妻财，须从兑为泽二爻借伏神妻财丁卯木');
  assert.equal(ly.lines[1].fushen.stem, '丁');
  assert.equal(ly.lines[1].fushen.branch, '卯');
  assert.ok(ly.lines[1].fushen.relationToFei.includes('伏生飞'), '二爻卯木伏午火之下须标明伏生飞(泄气)');
  assert.equal(ly.diagnosis.yongshen.primaryRole, '妻财', '寻人/失物(逃仆)主用神须为妻财');
  assert.equal(ly.diagnosis.yongshen.fromFushen, true, '水山蹇无明财，主用神必须标记来自伏神');
});
