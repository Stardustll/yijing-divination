import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { divine } from '../src/core/divine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = join(HERE, '..');
const WORKSPACE_ROOT = join(PROJECT_DIR, '..');

/**
 * 递归收集目录下指定扩展名的全部脚本文件。
 * @param {string} dir 起始目录
 * @returns {string[]} 匹配文件路径列表
 */
function collectJsFiles(dir) {
  const results = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) results.push(...collectJsFiles(full));
    else if (entry.endsWith('.mjs') || entry.endsWith('.js')) results.push(full);
  }
  return results;
}

test('门禁4.1：梅花易数体用判定、乾坤无互特例、五种生克层级、四季卦气与绝不混派校验', () => {
  const qianMoving3 = divine({
    mode: 'meihua',
    method: 'manual',
    lines: [7, 7, 9, 7, 7, 7],
    question: '测乾卦三爻动',
    ganzhiOverride: { monthBranch: '申', dayGanZhi: '甲子' }
  });
  assert.equal(qianMoving3.hexagrams.ben.fullName, '乾为天');
  assert.equal(qianMoving3.hexagrams.bian.fullName, '天泽履');
  assert.equal(qianMoving3.meihua.tiPosition, 'upper', '三爻在内卦动，上卦必为体');
  assert.equal(qianMoving3.meihua.yongPosition, 'lower', '三爻在内卦动，下卦必为用');
  assert.equal(qianMoving3.hexagrams.hu.fullName, '风火家人', '纯乾触发“乾坤无互，互其变卦”，天泽履之互必为风火家人');
  assert.equal(qianMoving3.meihua.huFromChanged, true, '纯乾必须显式标记 huFromChanged=true');
  assert.equal(qianMoving3.liuyao, null, '梅花模式严禁挂载 liuyao 字段');
  const { ruleIsolationNote, ...meihuaPayload } = qianMoving3.meihua;
  const meihuaJsonStr = JSON.stringify(meihuaPayload);
  for (const forbidden of ['六亲', '六神', '世爻', '应爻', '世应']) {
    assert.ok(!meihuaJsonStr.includes(forbidden), `梅花返回体严禁混入六爻术语：${forbidden}`);
  }

  const kunMoving4 = divine({
    mode: 'meihua',
    method: 'manual',
    lines: [8, 8, 8, 6, 8, 8],
    question: '测坤卦四爻动',
    ganzhiOverride: { monthBranch: '寅', dayGanZhi: '甲子' }
  });
  assert.equal(kunMoving4.hexagrams.ben.fullName, '坤为地');
  assert.equal(kunMoving4.hexagrams.bian.fullName, '雷地豫');
  assert.equal(kunMoving4.meihua.tiPosition, 'lower', '四爻在外卦动，下卦必为体');
  assert.equal(kunMoving4.meihua.yongPosition, 'upper', '四爻在外卦动，上卦必为用');
  assert.equal(kunMoving4.meihua.huFromChanged, true, '纯坤必须显式标记 huFromChanged=true');
  assert.equal(kunMoving4.hexagrams.hu.fullName, '水山蹇', '纯坤变雷地豫(000100)，变卦互卦为 001/010 水山蹇');

  const relationCases = [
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
    assert.equal(r.meihua.stages.start.relation, rc.expectRel, `${rc.name} 本卦体用关系应为 ${rc.expectRel}`);
    assert.ok(r.meihua.stages.start.level.includes(rc.expectLevel), `${rc.name} 吉凶层级应含 ${rc.expectLevel}`);
  }

  const seasonCases = [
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
    assert.equal(r.meihua.seasonalQi.tiStrength, sc.expectTiState, `${sc.month}月体卦卦气应为 ${sc.expectTiState}`);
  }
});

test('门禁4.2：周易古筮朱熹《易学启蒙》0~6爻七种变爻分支全覆盖校验', () => {
  const c0 = divine({ mode: 'zhouyi', method: 'manual', lines: [7, 7, 7, 7, 7, 7], question: '0变' });
  assert.equal(c0.zhouyi.movingCount, 0);
  assert.ok(JSON.stringify(c0.zhouyi).includes('元，亨，利，贞'), '0爻变应命中乾卦卦辞');

  const c1 = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 7, 7, 7, 7, 7], question: '1变' });
  assert.equal(c1.zhouyi.movingCount, 1);
  assert.ok(JSON.stringify(c1.zhouyi).includes('潜龙，勿用'), '1爻变初九应命中初九爻辞');

  const c2 = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 7, 7, 7, 9, 7], question: '2变' });
  assert.equal(c2.zhouyi.movingCount, 2);
  assert.equal(c2.zhouyi.primaryTexts[0].position, 5, '2爻变应以上爻(九五)为主');
  assert.ok(c2.zhouyi.primaryTexts[0].text.includes('飞龙在天'), '2爻变应以上爻(九五)为主');

  const c3Front = divine({ mode: 'zhouyi', method: 'manual', lines: [7, 7, 7, 9, 9, 9], question: '3变前十卦乾之泰' });
  assert.equal(c3Front.zhouyi.movingCount, 3);
  assert.equal(c3Front.zhouyi.isFirstTen, true, '初爻不变之3爻变必为前十卦');
  assert.equal(c3Front.zhouyi.primaryTexts[0].hexagramName, '乾为天', '前十卦主贞，以本卦卦辞为主');

  const c3Back = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 9, 9, 7, 7, 7], question: '3变后十卦乾之否' });
  assert.equal(c3Back.zhouyi.movingCount, 3);
  assert.equal(c3Back.zhouyi.isFirstTen, false, '初爻变之3爻变必为后十卦');
  assert.equal(c3Back.zhouyi.primaryTexts[0].hexagramName, '天地否', '后十卦主悔，以之卦卦辞为主');

  const c4 = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 7, 9, 9, 7, 9], question: '4变' });
  assert.equal(c4.zhouyi.movingCount, 4);
  assert.equal(c4.zhouyi.primaryTexts[0].position, 2, '4爻变应以之卦二不变爻中下爻(2爻)为主');
  assert.equal(c4.zhouyi.secondaryTexts[0].position, 5, '4爻变辅占应为之卦上位不变爻(5爻)');

  const c5 = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 9, 7, 9, 9, 9], question: '5变' });
  assert.equal(c5.zhouyi.movingCount, 5);
  assert.equal(c5.zhouyi.primaryTexts[0].position, 3, '5爻变应以之卦唯一不变爻(三爻)占');

  const c6Qian = divine({ mode: 'zhouyi', method: 'manual', lines: [9, 9, 9, 9, 9, 9], question: '乾6变用九' });
  assert.ok(c6Qian.zhouyi.primaryTexts[0].text.includes('见群龙无首'), '乾六爻皆变必须占乾用九');

  const c6Kun = divine({ mode: 'zhouyi', method: 'manual', lines: [6, 6, 6, 6, 6, 6], question: '坤6变用六' });
  assert.ok(c6Kun.zhouyi.primaryTexts[0].text.includes('利永贞'), '坤六爻皆变必须占坤用六');

  const c6Kan = divine({ mode: 'zhouyi', method: 'manual', lines: [6, 9, 6, 6, 9, 6], question: '坎6变离' });
  assert.equal(c6Kan.hexagrams.ben.fullName, '坎为水');
  assert.equal(c6Kan.hexagrams.bian.fullName, '离为火');
  assert.equal(c6Kan.zhouyi.primaryTexts[0].hexagramName, '离为火', '余卦六爻皆变必须占之卦卦辞');
  assert.ok(c6Kan.zhouyi.primaryTexts[0].text.includes('利贞，亨。畜牝牛，吉'), '余卦六爻皆变必须命中离卦卦辞');
});

test('门禁4.3：CLI、Skill 与独立打包 Skill 脱离原路径执行自检', () => {
  const cliOut = execFileSync(process.execPath, [join(PROJECT_DIR, 'src', 'cli.mjs'), '--selfcheck'], { encoding: 'utf8' });
  assert.ok(cliOut.length > 0, 'src/cli.mjs --selfcheck 应输出自检信息');

  const skillScript = join(PROJECT_DIR, 'skill', 'scripts', 'divine.mjs');
  const skillOut = execFileSync(process.execPath, [skillScript, '--selfcheck'], { encoding: 'utf8' });
  assert.ok(skillOut.length > 0, 'skill/scripts/divine.mjs --selfcheck 应通过');

  const distSkillDir = join(PROJECT_DIR, 'dist', 'yijing-divination-skill');
  assert.ok(existsSync(join(distSkillDir, 'SKILL.md')), '独立 Skill 包必须包含 SKILL.md');
  assert.ok(existsSync(join(distSkillDir, 'scripts', 'divine.mjs')), '独立 Skill 包必须包含 scripts/divine.mjs');

  const isolatedDir = join(WORKSPACE_ROOT, 'temp', 'verifier', 'isolated-skill-check');
  rmSync(isolatedDir, { recursive: true, force: true });
  mkdirSync(isolatedDir, { recursive: true });
  cpSync(distSkillDir, isolatedDir, { recursive: true });

  const isolatedSelf = execFileSync(process.execPath, [join(isolatedDir, 'scripts', 'divine.mjs'), '--selfcheck'], {
    cwd: isolatedDir,
    encoding: 'utf8'
  });
  assert.ok(isolatedSelf.length > 0, '独立 Skill 包脱离原路径后 --selfcheck 必须通过');

  const isolatedRun = execFileSync(
    process.execPath,
    [join(isolatedDir, 'scripts', 'divine.mjs'), '--mode', 'liuyao', '--method', 'manual', '--lines', '8,6,7,7,7,7', '--question', '独立包测试', '--format', 'json'],
    { cwd: isolatedDir, encoding: 'utf8' }
  );
  const parsed = JSON.parse(isolatedRun);
  assert.equal(parsed.hexagrams.ben.fullName, '天山遁', '独立 Skill 包排盘输出必须与引擎一致');
  rmSync(isolatedDir, { recursive: true, force: true });
});

test('门禁4.4：代码质量（顶层函数 JSDoc）与项目根目录卫生检查', () => {
  const roots = [
    join(PROJECT_DIR, 'src'),
    join(PROJECT_DIR, 'web'),
    join(PROJECT_DIR, 'skill', 'scripts')
  ];
  const missingJsdoc = [];

  for (const root of roots) {
    for (const file of collectJsFiles(root)) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+\w+\s*\(/.test(line)) {
          let j = i - 1;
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
  }

  assert.deepEqual(missingJsdoc, [], `以下顶层函数缺少标准 JSDoc 注释:\n${missingJsdoc.join('\n')}`);

  const leakedArtifacts = readdirSync(PROJECT_DIR).filter(name =>
    /(?:\.db(?:-wal|-shm)?|\.log|\.tmp|\.bak)$/i.test(name)
  );
  assert.deepEqual(leakedArtifacts, [], `项目根目录不应残留运行产物: ${leakedArtifacts.join(', ')}`);
});
