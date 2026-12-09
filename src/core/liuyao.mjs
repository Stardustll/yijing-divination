import { readFileSync } from 'node:fs';
import { LINE_META } from './casting.mjs';

const TRIGRAMS = JSON.parse(readFileSync(new URL('../data/trigrams.json', import.meta.url), 'utf8'));
const HEXAGRAMS = JSON.parse(readFileSync(new URL('../data/hexagrams.json', import.meta.url), 'utf8'));
const GANZHI = JSON.parse(readFileSync(new URL('../data/ganzhi-rules.json', import.meta.url), 'utf8'));
const CATEGORIES = JSON.parse(readFileSync(new URL('../data/yongshen-categories.json', import.meta.url), 'utf8'));

const TRIGRAM_BY_NAME = new Map(TRIGRAMS.map((t) => [t.name, t]));
const HEX_BY_BINARY = new Map(HEXAGRAMS.map((h) => [h.binary, h]));
const PURE_HEX_BY_PALACE = new Map(
  HEXAGRAMS.filter((h) => h.palaceRank === '本宫').map((h) => [h.palace, h])
);
const BRANCH_MAP = new Map(GANZHI.earthlyBranches.map((b) => [b.name, b]));
const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.id, c]));

const ALL_LIUQIN = ['父母', '兄弟', '官鬼', '妻财', '子孙'];
const SEASON_RESIDUAL_ELEMENT = { 辰: '木', 未: '火', 戌: '金', 丑: '水' };
const GENERATES = GANZHI.wuxing.generates;
const CONTROLS = GANZHI.wuxing.controls;
const LIUCHONG_MAP = GANZHI.branchRelations.liuchong.map;
const LIUHE_MAP = GANZHI.branchRelations.liuhe.map;
const CHANGSHENG_MAP = GANZHI.twelveChangsheng.branchToStage;
const JINSHEN_MAP = GANZHI.jintuiShen.jinShen;
const TUISHEN_MAP = GANZHI.jintuiShen.tuiShen;

const RULE_GLOSSARY = {
  yuepo: '《增删卜易·月破章》：与月建相冲为月破，目前受克无力，须待出月、实破或合破方有用。',
  andong: '《增删卜易·日辰章》：旺相静爻逢日辰相冲为暗动，力量等同明动，且有隐秘迅速发动之象。',
  ripo: '《增删卜易·日辰章》：休囚无气之静爻逢日辰相冲为日破，冲散无用。',
  dong_bu_san: '《增删卜易·元神忌神衰旺章》：神兆机于动，动爻逢日冲不言散，旺相者冲之愈速。',
  xunkong_fake: '《增删卜易·旬空章》：旺相、发动、得生扶或动化空者皆非真空，待出空、冲空填实即应。',
  xunkong_true: '《增删卜易·旬空章》：春土夏金秋木冬火，静而休囚死绝又无生扶兼空者为真空，到底无用。',
  huitousheng: '《增删卜易·动变章》：动爻变出之爻回头生助本位动爻，如春木得雨，吉力倍增。',
  huitouke: '《增删卜易·动变章》：动爻变出之爻回头克制本位动爻，乃自身化祸，最凶之象。',
  huajin: '《增删卜易·进神退神章》：亥化子、寅化卯、巳化午、申化酉、丑辰未戌顺进为化进神，用神化进如春木日荣。',
  huatui: '《增删卜易·进神退神章》：子化亥、卯化寅、午化巳、酉化申、辰丑戌未逆退为化退神，用神化退渐消渐减。',
  huahe: '《增删卜易·六合章》：动爻与本位变爻六合，贪合忘生、贪合忘克，须待日辰冲开变爻方效。',
  huachong: '《增删卜易·反伏章》：动爻化出相冲地支为爻变反吟，主事体反复波折。',
  huakong: '《增删卜易·旬空章》：动爻变出旬空地支，目下暂未应验，须待变爻出空填实之日方验。',
  huapo: '《增删卜易·月破章》：动爻变出月破地支，变爻力量大减，待实破或出月方起效。',
  huamu: '《增删卜易·生旺墓绝章》：动爻化入自身五行墓库（木未火戌金丑水土辰），主收敛受困，待冲墓而出。',
  huajue: '《增删卜易·生旺墓绝章》：动爻化入绝地（金寅木申火亥水土巳），衰绝为凶；若土化巳有气则论生不论绝。',
  fuyin: '《增删卜易·反伏章》：动爻变出同支为伏吟，主忧郁迟滞、久拖难进。',
  fushen: '《卜筮正宗》《增删卜易·飞伏神章》：用神不上卦时从本宫八纯卦同位借取伏神，须察飞伏生克与冲飞提伏条件。',
  liuchong_hex: '《增删卜易·六冲章》：六冲卦主急、散、变动；近病逢冲即愈，久病逢冲则危，婚姻忌冲。',
  liuhe_hex: '《增删卜易·六合章》：六合卦主和合、持久、缓滞；婚姻合作大吉，官司久病忌合。',
  sanhe: '《增删卜易·六合章》：申子辰水、亥卯未木、寅午戌火、巳酉丑金成三合局，合用神原神大吉，合忌神大凶。'
};

/**
 * 计算两五行之间的生克关系（以 target 为受作用方，actor 为施作用方）。
 *
 * @param {string} actor 施加作用五行
 * @param {string} target 承受作用五行
 * @returns {'生'|'克'|'扶'|'泄'|'耗'} 五行作用动词
 */
function elementAction(actor, target) {
  if (actor === target) return '扶';
  if (GENERATES[actor] === target) return '生';
  if (CONTROLS[actor] === target) return '克';
  if (GENERATES[target] === actor) return '泄';
  return '耗';
}

/**
 * 装配任意重卦的静态京房纳甲六爻骨架（自初爻 index 0 至上爻 index 5）。
 * 变卦装六亲时可通过 palaceElementOverride 强制按本卦本宫五行装配。
 *
 * @param {object} hexagram hexagrams.json 中的卦对象
 * @param {string} [palaceElementOverride] 可选指定本宫五行（变卦必传本卦本宫五行）
 * @returns {Array<object>} 长度为 6 的纳甲爻数组（index 0 = 初爻）
 */
export function buildStaticNajia(hexagram, palaceElementOverride) {
  const lowerTri = TRIGRAM_BY_NAME.get(hexagram.lowerTrigram);
  const upperTri = TRIGRAM_BY_NAME.get(hexagram.upperTrigram);
  const palaceElement = palaceElementOverride || hexagram.palaceElement;
  const matrix = GANZHI.wuxing.matrix[palaceElement];

  const rows = [];
  for (let i = 0; i < 6; i++) {
    const isInner = i < 3;
    const stem = isInner ? lowerTri.najia.innerStem : upperTri.najia.outerStem;
    const branch = isInner ? lowerTri.najia.innerBranches[i] : upperTri.najia.outerBranches[i - 3];
    const element = BRANCH_MAP.get(branch).element;
    const liuqin = matrix[element].liuqin;
    const lineText = hexagram.lines[i];
    rows.push({
      position: i + 1,
      label: lineText.label,
      yinYang: hexagram.binary[i] === '1' ? '阳' : '阴',
      bit: hexagram.binary[i],
      stem,
      branch,
      ganzhi: `${stem}${branch}`,
      element,
      liuqin,
      isShi: hexagram.shiLine === i + 1,
      isYing: hexagram.yingLine === i + 1,
      yaoci: lineText.yaoci,
      xiaoxiang: lineText.xiaoxiang
    });
  }
  return rows;
}

/**
 * 检测本卦动变与月日共同构成的三合局（覆盖三动成局、初三/四六配变爻成局、两动+月日/虚一待用）。
 *
 * @param {Array<object>} lines 已装卦的六爻明细数组
 * @param {object} calendarInfo 历法对象
 * @param {string} palaceElement 本卦本宫五行
 * @param {string} shiElement 世爻五行
 * @returns {Array<object>} 检测到的三合局数组
 */
function detectSanhe(lines, calendarInfo, palaceElement, shiElement) {
  const activeLines = lines.filter((l) => l.isMoving || l.isAndong);
  const results = [];

  for (const group of GANZHI.branchRelations.sanhe) {
    const needed = group.branches;
    const liuqin = GANZHI.wuxing.matrix[palaceElement][group.resultElement].liuqin;
    const shiAct = elementAction(group.resultElement, shiElement);
    const feedsShi = shiAct === '生' || shiAct === '扶';
    const hurtsShi = shiAct === '克';

    // 1. 三动/暗动直接成局
    const activeHits = needed.map((br) => activeLines.find((l) => l.branch === br)).filter(Boolean);
    if (activeHits.length === 3) {
      results.push({
        type: '三动成局',
        complete: true,
        branches: needed,
        element: group.resultElement,
        liuqin,
        positions: activeHits.map((l) => l.position),
        feedsShi,
        hurtsShi,
        note: `第${activeHits.map((l) => l.position).join('、')}爻（${activeHits.map((l) => l.branch).join('')}）同动成${needed.join('')}三合${group.resultElement}局（${liuqin}局）`
      });
      continue;
    }

    // 2. 内卦初三同动含变爻 / 外卦四六同动含变爻成局
    for (const [p1, p2, scope] of [[1, 3, '内卦初三'], [4, 6, '外卦四六']]) {
      const l1 = lines[p1 - 1];
      const l2 = lines[p2 - 1];
      if (l1.isMoving && l2.isMoving) {
        const pool = [l1.branch, l2.branch, l1.changed.branch, l2.changed.branch];
        if (needed.every((br) => pool.includes(br))) {
          results.push({
            type: `${scope}动变成局`,
            complete: true,
            branches: needed,
            element: group.resultElement,
            liuqin,
            positions: [p1, p2],
            feedsShi,
            hurtsShi,
            note: `${scope}两爻同动连同变爻凑齐${needed.join('')}三合${group.resultElement}局（${liuqin}局）`
          });
          break;
        }
      }
    }
    if (results.some((r) => r.branches === needed)) continue;

    // 3. 两动爻（含暗动）加月建或日辰补齐第三支，或静爻待冲起（虚一待用）
    if (activeHits.length === 2) {
      const missingBranch = needed.find((br) => !activeHits.some((l) => l.branch === br));
      const matchedDayOrMonth = [];
      if (calendarInfo.monthBranch === missingBranch) matchedDayOrMonth.push(`月建${missingBranch}`);
      if (calendarInfo.dayBranch === missingBranch) matchedDayOrMonth.push(`日辰${missingBranch}`);
      const staticLine = lines.find((l) => !l.isMoving && !l.isAndong && l.branch === missingBranch);

      if (matchedDayOrMonth.length > 0) {
        results.push({
          type: '两动合日月成局',
          complete: true,
          branches: needed,
          element: group.resultElement,
          liuqin,
          positions: activeHits.map((l) => l.position),
          feedsShi,
          hurtsShi,
          note: `第${activeHits.map((l) => l.position).join('、')}爻发动，得${matchedDayOrMonth.join('与')}补足${missingBranch}，成${needed.join('')}三合${group.resultElement}局（${liuqin}局）`
        });
      } else if (staticLine) {
        results.push({
          type: '虚一待用',
          complete: false,
          branches: needed,
          element: group.resultElement,
          liuqin,
          positions: [...activeHits.map((l) => l.position), staticLine.position],
          missingBranch,
          feedsShi,
          hurtsShi,
          note: `第${activeHits.map((l) => l.position).join('、')}爻动而第${staticLine.position}爻${missingBranch}静，虚一待用，待冲起或值${missingBranch}之时成${group.resultElement}局（${liuqin}局）`
        });
      }
    }
  }
  return results;
}

/**
 * 收集与整理本卦常见辅助神煞（标明辅参，不覆盖五行生克主线）。
 *
 * @param {object} calendarInfo 历法信息
 * @param {Array<object>} lines 六爻数组
 * @returns {Array<object>} 神煞映射列表
 */
function computeShensha(calendarInfo, lines) {
  const list = [];
  for (const [key, cfg] of Object.entries(GANZHI.shensha)) {
    if (key === 'note') continue;
    const basisVal = cfg.basis === 'dayStem'
      ? calendarInfo.dayStem
      : cfg.basis === 'monthBranch'
        ? calendarInfo.monthBranch
        : calendarInfo.dayBranch;
    const raw = cfg.table[basisVal];
    const branches = Array.isArray(raw) ? raw : [raw];
    const hitPositions = lines.filter((l) => branches.includes(l.branch)).map((l) => l.position);
    list.push({
      id: key,
      name: cfg.name,
      branches,
      hitPositions,
      meaning: cfg.meaning
    });
  }
  return list;
}

const DEFAULT_LIUYAO_WEIGHTS = {
  monthWeight: 1.0,
  dayWeight: 1.0,
  movingLineWeight: 1.2,
  xunkongPenalty: 1.0,
  yuepoPenalty: 1.0,
  andongBonus: 1.0,
  shiYingWeight: 1.0,
  includeShenshaInPrompt: false,
  strictClassicPriority: 'zengshan',
  yingqiBias: 'balanced'
};

/**
 * 依据《增删卜易》原则定位主用神、原神、忌神、仇神，并结合 strategyConfig 生成结构化可审计断卦结论与应期候选。
 * 严禁使用机械百分比打分，每条断语附带盘面事实与古籍出处。
 *
 * @param {object} ctx 排盘上下文（lines, calendarInfo, benHex, bianHex, categoryId, sanhe, hexPatterns, shensha, strategyConfig）
 * @returns {object} 分类用神定位与诊断结论对象
 */
function buildLiuyaoDiagnosis(ctx) {
  const { lines, calendarInfo, benHex, bianHex, categoryId, sanhe, hexPatterns, shensha = [], strategyConfig = null } = ctx;
  const lw = { ...DEFAULT_LIUYAO_WEIGHTS, ...(strategyConfig?.liuyaoWeights || {}) };
  const aiStyle = strategyConfig?.aiReadingStyle || {};
  const directness = aiStyle.directness || 'balanced';
  const appliedGuidelines = (aiStyle.customGuidelines || [])
    .filter((g) => g && g.rule && (!g.scope || g.scope === 'all' || g.scope === 'liuyao'));

  const cat = CATEGORY_MAP.get(categoryId) || null;
  const shiLineObj = lines[benHex.shiLine - 1];
  const yingLineObj = lines[benHex.yingLine - 1];

  // 决定主用神六亲（如健康/出行/官司以世爻为主，其余依分类六亲，未指定类别时以世爻为主）
  const useShiAsPrimary = !cat || cat.primaryYongshen === '世爻';
  const primaryLiuqin = useShiAsPrimary ? shiLineObj.liuqin : cat.primaryYongshen;

  // 选定主用神爻位（支持飞伏神与多现择旺/择动/择持世）
  let yongshenLines = [];
  let yongshenFromFushen = false;
  if (useShiAsPrimary) {
    yongshenLines = [shiLineObj];
  } else {
    const onHex = lines.filter((l) => l.liuqin === primaryLiuqin);
    if (onHex.length > 0) {
      // 《增删卜易》两现取用原则：优先动爻/暗动 > 临月建/日辰 > 持世 > 旺相不空破，受策略权重调节
      yongshenLines = [...onHex].sort((a, b) => {
        const rank = (l) => (
          (l.isMoving ? 14 * lw.movingLineWeight : 0)
          + (l.isAndong ? 14 * lw.andongBonus : 0)
          + (l.isLinYue ? 8 * lw.monthWeight : 0)
          + (l.isLinRi ? 8 * lw.dayWeight : 0)
          + (l.isShi ? 4 * lw.shiYingWeight : 0)
          + (l.isStrong ? 2 * ((lw.monthWeight + lw.dayWeight) / 2) : 0)
          - (l.isYuepo ? 3 * lw.yuepoPenalty : 0)
          - (l.isRipo ? 3 * lw.dayWeight : 0)
          - (l.isXunkong && lw.xunkongPenalty > 1.0 ? (l.xunkongType === '真空' ? 2.5 : 1.0) * (lw.xunkongPenalty - 1.0) : 0)
        );
        return rank(b) - rank(a);
      });
    } else {
      const fuHost = lines.find((l) => l.fushen && l.fushen.liuqin === primaryLiuqin);
      if (fuHost) {
        yongshenFromFushen = true;
        yongshenLines = [fuHost];
      }
    }
  }

  const primaryLine = yongshenLines[0] || shiLineObj;
  const primaryElement = yongshenFromFushen ? primaryLine.fushen.element : primaryLine.element;

  // 反推原神（生用神）、忌神（克用神）、仇神（克原神生忌神）之六亲
  const yuanshenEl = GANZHI.wuxing.generatedBy[primaryElement];
  const jishenEl = GANZHI.wuxing.controlledBy[primaryElement];
  const choushenEl = GANZHI.wuxing.generatedBy[jishenEl];
  const matrix = GANZHI.wuxing.matrix[benHex.palaceElement];
  const yuanshenLiuqin = matrix[yuanshenEl].liuqin;
  const jishenLiuqin = matrix[jishenEl].liuqin;
  const choushenLiuqin = matrix[choushenEl].liuqin;

  const yuanshenLines = lines.filter((l) => l.liuqin === yuanshenLiuqin);
  const jishenLines = lines.filter((l) => l.liuqin === jishenLiuqin);
  const choushenLines = lines.filter((l) => l.liuqin === choushenLiuqin);

  const evidenceEntries = [];
  const favorableEntries = [];
  const riskEntries = [];
  const yingqiRaw = [];
  const yingqiSeen = new Set();

  const pushEvidence = (item, priority = 500) => {
    evidenceEntries.push({ item, priority, order: evidenceEntries.length });
  };
  const pushFavorable = (text, priority = 500) => {
    favorableEntries.push({ text, priority, order: favorableEntries.length });
  };
  const pushRisk = (text, priority = 500) => {
    riskEntries.push({ text, priority, order: riskEntries.length });
  };
  const addYingqi = (branch, timingRule, explanation, source, pace = 'delayed') => {
    const key = `${branch}:${timingRule}`;
    if (yingqiSeen.has(key)) return;
    yingqiSeen.add(key);
    yingqiRaw.push({ branch, timingRule, explanation, source, pace, order: yingqiRaw.length });
  };

  // 1. 评估主用神本身状态（含伏神情形）
  let posSignals = 0;
  let negSignals = 0;
  const moveScale = lw.movingLineWeight / 1.2;
  const rootScale = (lw.monthWeight + lw.dayWeight) / 2;

  if (yongshenFromFushen) {
    const fu = primaryLine.fushen;
    const fuScale = lw.strictClassicPriority === 'bushi' ? 1.2 : 1.0;
    const fuSource = lw.strictClassicPriority === 'bushi'
      ? '《卜筮正宗·飞伏神十八问答》《增删卜易·飞伏神章》'
      : '《卜筮正宗》《增删卜易·飞伏神章》';
    pushEvidence({
      title: `用神${primaryLiuqin}不上卦，伏藏于第${primaryLine.position}爻下`,
      detail: `取本宫纯卦同位伏神「${fu.liuqin}${fu.ganzhi}${fu.element}」伏于飞神「${primaryLine.liuqin}${primaryLine.ganzhi}${primaryLine.element}」之下，关系为【${fu.relationToFei}】。${fu.usable ? '具备出伏引拔条件：' + fu.conditions.join('、') : '目下伏藏受阻：' + fu.blockers.join('、')}。`,
      source: fuSource,
      impact: fu.usable ? 'neutral' : 'negative',
      highlightLines: [primaryLine.position]
    }, 1000);
    if (fu.usable) posSignals += 1 * fuScale;
    else {
      negSignals += 2 * fuScale;
      pushRisk(`用神${primaryLiuqin}${fu.branch}${fu.element}伏藏未透（${fu.relationToFei}），须待冲克飞神或值日提挈`, Math.round(780 * fuScale));
    }
    const chongFei = LIUCHONG_MAP[primaryLine.branch];
    addYingqi(chongFei, '冲飞提伏', `逢${chongFei}（冲开飞神${primaryLine.branch}，提挈伏神${fu.branch}出伏）`, '《增删卜易·飞伏神章》', 'immediate');
    addYingqi(fu.branch, '伏神值日', `逢${fu.branch}（伏神当值现身之期）`, '《增删卜易·飞伏神章》', 'delayed');
  } else {
    const p = primaryLine;
    const strengthDesc = `${calendarInfo.monthBranch}月${p.monthStrength}（${p.monthRelation}），${calendarInfo.dayGanZhi}日${p.dayRelation}`;
    const isGoodRoot = p.isStrong && !p.isYuepo && !p.isRipo && p.xunkongType !== '真空';
    if (isGoodRoot) {
      posSignals += 2 * rootScale;
      pushFavorable(`主用神第${p.position}爻${p.liuqin}${p.ganzhi}${p.element}得时有气（${strengthDesc}）`, Math.round(740 * rootScale));
    } else {
      negSignals += 1 * rootScale;
      pushRisk(`主用神第${p.position}爻${p.liuqin}${p.ganzhi}${p.element}根基偏弱或受损（${strengthDesc}）`, Math.round(700 * rootScale));
    }
    pushEvidence({
      title: `主用神定位：第${p.position}爻 ${p.liuqin}${p.ganzhi}${p.element}${p.isShi ? '（持世）' : ''}`,
      detail: `${strengthDesc}，日建十二长生临「${p.dayChangsheng}」${p.isXunkong ? `，值旬空（${p.xunkongType}）` : ''}${p.isYuepo ? '，临月破' : ''}${p.isAndong ? '，日冲暗动' : ''}${p.isRipo ? '，休囚日破' : ''}。`,
      source: '《增删卜易·用神章》',
      impact: isGoodRoot ? 'positive' : 'negative',
      highlightLines: [p.position]
    }, 1000);

    if (p.isXunkong) {
      if (p.xunkongType === '真空') {
        negSignals += 2 * lw.xunkongPenalty;
        pushRisk(`用神${p.branch}值真空（休囚死绝且无生扶），恐难落实`, Math.round(820 * lw.xunkongPenalty));
      } else {
        if (lw.xunkongPenalty > 1.0) {
          negSignals += 0.6 * (lw.xunkongPenalty - 1.0);
        }
        pushRisk(`用神${p.branch}旬空（${p.xunkongType}），目下未实，须待出空或冲空`, Math.round(720 * lw.xunkongPenalty));
        addYingqi(p.branch, '出空填实', `逢${p.branch}（用神出空填实之期）`, '《增删卜易·旬空章》', 'delayed');
        addYingqi(LIUCHONG_MAP[p.branch], '冲空则实', `逢${LIUCHONG_MAP[p.branch]}（冲起旬空用神${p.branch}）`, '《增删卜易·旬空章》', 'immediate');
      }
      if (lw.xunkongPenalty >= 1.15) {
        pushEvidence({
          title: `旬空专项警示（策略加权 ${lw.xunkongPenalty.toFixed(2)}）：第${p.position}爻${p.branch}${p.xunkongType}`,
          detail: `当前策略对旬空风险提高敏感度，第${p.position}爻${p.liuqin}${p.branch}落空，未出空填实前不宜轻言成局。`,
          source: '《增删卜易·旬空章》',
          impact: p.xunkongType === '真空' ? 'negative' : 'timing',
          highlightLines: [p.position]
        }, Math.round(790 * lw.xunkongPenalty));
      }
    }
    if (p.isYuepo) {
      negSignals += 2 * lw.yuepoPenalty;
      pushRisk(`用神${p.branch}遭月建${calendarInfo.monthBranch}冲破，目下受损无力`, Math.round(810 * lw.yuepoPenalty));
      if (lw.yuepoPenalty >= 1.15) {
        pushEvidence({
          title: `月破专项警示（策略加权 ${lw.yuepoPenalty.toFixed(2)}）：第${p.position}爻${p.branch}月破`,
          detail: `当前策略强化月破核验，第${p.position}爻${p.branch}遭月建${calendarInfo.monthBranch}冲破，须待出月或实破合破方能起用。`,
          source: '《增删卜易·月破章》',
          impact: 'negative',
          highlightLines: [p.position]
        }, Math.round(790 * lw.yuepoPenalty));
      }
      addYingqi(p.branch, '实破出月', `逢${p.branch}或出${calendarInfo.monthBranch}月（填实月破）`, '《增删卜易·月破章》', 'delayed');
      addYingqi(LIUHE_MAP[p.branch], '合破补救', `逢${LIUHE_MAP[p.branch]}（六合补破）`, '《增删卜易·月破章》', 'delayed');
    }
    if (p.isMoving) {
      const r = p.relations;
      const cb = p.changed.branch;
      if (r.huitousheng || r.huajin) {
        posSignals += 2 * moveScale;
        const tag = [r.huitousheng && '回头生', r.huajin && '化进神'].filter(Boolean).join('、');
        pushFavorable(`用神第${p.position}爻发动化出${p.changed.liuqin}${p.changed.ganzhi}（${tag}），势头向好`, Math.round(780 * moveScale));
        pushEvidence({
          title: `用神动变大利：${tag}`,
          detail: `第${p.position}爻${p.branch}动化${cb}（${p.changed.liuqin}${p.changed.element}），${r.huitousheng ? '变爻回头相生' : ''}${r.huajin ? '顺化进神日进无疆' : ''}。`,
          source: '《增删卜易·进神退神章》',
          impact: 'positive',
          highlightLines: [p.position]
        }, Math.round(760 * moveScale));
      }
      const effectiveHuajue = r.huajue && !(p.element === '土' && cb === '巳');
      if (r.huitouke || r.huatui || effectiveHuajue || r.huamu) {
        negSignals += (r.huitouke ? 3 : 2) * moveScale;
        const tag = [r.huitouke && '回头克', r.huatui && '化退神', effectiveHuajue && '化绝', r.huamu && '化墓'].filter(Boolean).join('、');
        pushRisk(`用神第${p.position}爻动化${p.changed.liuqin}${p.changed.ganzhi}（${tag}），构成关键阻力或反噬`, Math.round((r.huitouke ? 860 : 790) * moveScale));
        pushEvidence({
          title: `用神动变受制：${tag}`,
          detail: `第${p.position}爻${p.branch}动化${cb}（${p.changed.liuqin}${p.changed.element}），${r.huitouke ? '变爻回头克制本爻，须高度防范' : ''}${r.huatui ? '化退神主势头减退、后劲不足' : ''}${r.huamu ? '化入墓库暂受困滞' : ''}${effectiveHuajue ? '化入绝地后力枯竭' : ''}。`,
          source: '《增删卜易·动变章》',
          impact: 'negative',
          highlightLines: [p.position]
        }, Math.round((r.huitouke ? 840 : 770) * moveScale));
        if (r.huitouke) {
          addYingqi(cb, '克神当令（凶应）', `逢${cb}（回头克神${cb}临值当令，防不利应验）`, '《增删卜易·日辰章》', 'immediate');
        }
        if (r.huamu) {
          addYingqi(LIUCHONG_MAP[cb], '冲墓而出', `逢${LIUCHONG_MAP[cb]}（冲开墓库${cb}）`, '《增删卜易·生旺墓绝章》', 'delayed');
        }
      }
      if (r.huahe) {
        addYingqi(LIUCHONG_MAP[cb], '冲开动合', `逢${LIUCHONG_MAP[cb]}（冲开动爻与变爻${cb}之六合羁绊）`, '《增删卜易·六合章》', 'immediate');
      }
      if (r.huakong) {
        addYingqi(cb, '变爻出空', `逢${cb}（变爻${cb}出空填实方应）`, '《增删卜易·旬空章》', 'delayed');
      }
      if (!r.huitouke && !r.huakong && !r.huahe) {
        addYingqi(p.branch, '动逢值日', `逢${p.branch}（用神当值）`, '《增删卜易·应期总纲》', 'immediate');
        addYingqi(LIUHE_MAP[p.branch], '动逢合住', `逢${LIUHE_MAP[p.branch]}（动待合而定局）`, '《增删卜易·应期总纲》', 'delayed');
      }
    } else if (!p.isXunkong && !p.isYuepo) {
      addYingqi(p.branch, '静逢值日', `逢${p.branch}（静爻当值）`, '《增删卜易·应期总纲》', 'delayed');
      addYingqi(LIUCHONG_MAP[p.branch], '静待冲起', `逢${LIUCHONG_MAP[p.branch]}（冲起静爻）`, '《增删卜易·应期总纲》', 'immediate');
    }
  }

  // 2. 扫描全卦动爻、暗动爻对主用神及世爻的生克作用（原神/忌神/化合羁绊/变出用神化空）
  const activeLines = lines.filter((l) => l.isMoving || l.isAndong);
  for (const act of activeLines) {
    if (act.position === primaryLine.position && !yongshenFromFushen) continue;
    const actToYong = elementAction(act.element, primaryElement);
    const actToShi = elementAction(act.element, shiLineObj.element);
    const changedIsYong = act.isMoving && act.changed.liuqin === primaryLiuqin;
    const actMode = act.isMoving ? '发动' : '暗动';
    const actScale = act.isMoving ? moveScale : lw.andongBonus;

    if (act.isMoving && act.relations.huakong && (actToShi === '生' || changedIsYong)) {
      posSignals += 1 * actScale;
      pushFavorable(`第${act.position}爻${act.liuqin}${act.ganzhi}发动生世或化出${act.changed.liuqin}${act.changed.branch}（旬空），待出空填实见效`, Math.round(700 * actScale));
      pushEvidence({
        title: `动爻生世/化用逢空：第${act.position}爻${act.branch}化${act.changed.branch}空`,
        detail: `第${act.position}爻${act.liuqin}${act.ganzhi}发动（${act.relations.huitousheng ? '兼得变爻回头生' : ''}），变出${act.changed.liuqin}${act.changed.branch}值旬空，目下暂未显应，待${act.changed.branch}出空即应。`,
        source: '《增删卜易·元神忌神衰旺章》',
        impact: 'timing',
        highlightLines: [act.position, shiLineObj.position]
      }, Math.round(710 * Math.max(actScale, lw.xunkongPenalty)));
      addYingqi(act.changed.branch, '变爻出空', `逢${act.changed.branch}（变爻${act.changed.liuqin}${act.changed.branch}出空填实方应）`, '《增删卜易·元神忌神衰旺章》', 'delayed');
    }
    if (actToYong === '生') {
      const isBound = act.isMoving && act.relations.huahe;
      const isHurt = act.isMoving && (act.relations.huitouke || act.relations.huakong || act.relations.huatui);
      if (isBound) {
        pushRisk(`原神第${act.position}爻${act.liuqin}${act.branch}${actMode}化${act.changed.branch}贪合忘生，暂难生助用神`, Math.round(720 * actScale));
        pushEvidence({
          title: `原神贪合忘生：第${act.position}爻${act.branch}化${act.changed.branch}`,
          detail: `第${act.position}爻${act.liuqin}${act.ganzhi}本欲生助用神，但动化${act.changed.branch}六合绊住，须待冲开${act.changed.branch}之期方施生扶。`,
          source: '《增删卜易·用神元神忌神仇神章》',
          impact: 'timing',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(720 * actScale));
        addYingqi(LIUCHONG_MAP[act.changed.branch], '冲开合神', `逢${LIUCHONG_MAP[act.changed.branch]}（冲去${act.changed.branch}解开原神${act.branch}之合绊，原神得以生用）`, '《增删卜易·用神元神忌神仇神章》', 'immediate');
      } else if (act.isMoving && act.relations.huakong) {
        posSignals += 1 * actScale;
        pushEvidence({
          title: `原神发动化空：第${act.position}爻${act.branch}化${act.changed.branch}空`,
          detail: `第${act.position}爻${act.liuqin}${act.ganzhi}发动生用神（或生世），因化出旬空${act.changed.branch}，目下暂未到手，待${act.changed.branch}出空即应。`,
          source: '《增删卜易·元神忌神衰旺章》',
          impact: 'timing',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(700 * Math.max(actScale, lw.xunkongPenalty)));
        addYingqi(act.changed.branch, '变爻出空', `逢${act.changed.branch}（变爻出空填实，原神发力生用）`, '《增删卜易·元神忌神衰旺章》', 'delayed');
      } else if (!isHurt) {
        posSignals += 2 * actScale;
        pushFavorable(`原神第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}生扶用神，来源有力`, Math.round(760 * actScale));
        pushEvidence({
          title: `原神有力相生：第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}`,
          detail: `${act.liuqin}${act.branch}${act.element}${actMode}生助主用神${primaryElement}，为成事之核心助力。`,
          source: '《增删卜易·元神忌神衰旺章》',
          impact: 'positive',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(750 * actScale));
        if (act.isXunkong) {
          addYingqi(act.branch, '原神出空', `逢${act.branch}（动空原神出空生用）`, '《增删卜易·旬空章》', 'delayed');
        }
      }
    } else if (actToYong === '克') {
      const isRetreating = act.isMoving && (act.relations.huatui || act.relations.huitouke);
      if (isRetreating) {
        posSignals += 1 * actScale;
        pushFavorable(`忌神第${act.position}爻${act.liuqin}${act.ganzhi}虽动，但${act.relations.huatui ? '化退神' : '化回头克'}，自顾不暇`, Math.round(720 * actScale));
        pushEvidence({
          title: `忌神自弱：第${act.position}爻${act.liuqin}${act.branch}${act.relations.huatui ? '化退神' : '化回头克'}`,
          detail: `忌神发动但变爻${act.changed.branch}使其退气受制，克害之力大减。`,
          source: '《增删卜易·进神退神章》',
          impact: 'positive',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(720 * actScale));
      } else {
        negSignals += 2 * actScale;
        pushRisk(`忌神第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}直克用神`, Math.round(800 * actScale));
        pushEvidence({
          title: `忌神发动克用：第${act.position}爻${act.liuqin}${act.ganzhi}${actMode}`,
          detail: `${act.liuqin}${act.branch}${act.element}${actMode}克伤用神${primaryElement}，构成直接阻滞或损耗。`,
          source: '《增删卜易·用神元神忌神仇神章》',
          impact: 'negative',
          highlightLines: [act.position, primaryLine.position]
        }, Math.round(780 * actScale));
      }
    }
  }

  // 3. 三合局效应
  for (const sh of sanhe) {
    const shToYong = elementAction(sh.element, primaryElement);
    const isGoodSh = shToYong === '生' || shToYong === '扶' || sh.feedsShi;
    if (isGoodSh) {
      posSignals += 2 * moveScale;
      pushFavorable(`${sh.note}，汇成生扶大势`, Math.round(770 * moveScale));
    } else if (shToYong === '克' || sh.hurtsShi) {
      negSignals += 2 * moveScale;
      pushRisk(`${sh.note}，汇成克制之局`, Math.round(770 * moveScale));
    }
    pushEvidence({
      title: `三合局象：${sh.branches.join('')}合${sh.element}局（${sh.liuqin}局）`,
      detail: `${sh.note}${sh.feedsShi ? '，且生扶世爻' : sh.hurtsShi ? '，且克制世爻' : ''}。`,
      source: '《增删卜易·六合章》',
      impact: isGoodSh ? 'positive' : (shToYong === '克' || sh.hurtsShi ? 'negative' : 'neutral'),
      highlightLines: sh.positions
    }, Math.round(740 * moveScale));
  }

  // 4. 世应与六冲/六合格局
  const yingToShi = elementAction(yingLineObj.element, shiLineObj.element);
  const shiYingChong = LIUCHONG_MAP[shiLineObj.branch] === yingLineObj.branch;
  const shiYingHe = LIUHE_MAP[shiLineObj.branch] === yingLineObj.branch;
  const shiYingText = `世爻第${shiLineObj.position}爻（${shiLineObj.liuqin}${shiLineObj.ganzhi}${shiLineObj.element}）与应爻第${yingLineObj.position}爻（${yingLineObj.liuqin}${yingLineObj.ganzhi}${yingLineObj.element}）：应${yingToShi}世${shiYingHe ? '且世应六合' : ''}${shiYingChong ? '且世应六冲' : ''}`;
  if (shiYingHe || yingToShi === '生') posSignals += 1 * lw.shiYingWeight;
  if (shiYingChong || yingToShi === '克') negSignals += 1 * lw.shiYingWeight;
  pushEvidence({
    title: '世应主客关系',
    detail: `${shiYingText}。`,
    source: '《黄金策·总断千金赋》',
    impact: (shiYingHe || yingToShi === '生') ? 'positive' : (shiYingChong || yingToShi === '克') ? 'negative' : 'neutral',
    highlightLines: [shiLineObj.position, yingLineObj.position]
  }, Math.round(620 * lw.shiYingWeight));

  if (hexPatterns.chongHeTransition || benHex.isLiuchong || benHex.isLiuhe) {
    const patternTitle = hexPatterns.chongHeTransition
      || (benHex.isLiuchong ? '本卦六冲' : '本卦六合');
    const isHealth = categoryId === 'health';
    pushEvidence({
      title: `卦体格局：${patternTitle}`,
      detail: benHex.isLiuchong
        ? (isHealth ? '六冲卦占病须严辨近久：近病逢冲易速愈，久病逢冲防危重。' : '六冲卦主变动迅速、易于离散或节奏急促，谋合作婚姻不利长久，解纠纷则易了断。')
        : '六合卦主契合稳固、节奏缓和，利于婚姻合作守成；若占疾病官司则防缠绵迁延。',
      source: '《增删卜易·六冲六合章》',
      impact: 'neutral',
      highlightLines: [1, 2, 3, 4, 5, 6]
    }, 580);
  }

  // 4.5 可选神煞辅参展开（由 strategyConfig.liuyaoWeights.includeShenshaInPrompt 调控）
  if (lw.includeShenshaInPrompt) {
    const hitShensha = shensha.filter((s) => s.hitPositions.length > 0);
    if (hitShensha.length > 0) {
      pushEvidence({
        title: '神煞辅参（绝不凌驾五行生克）',
        detail: hitShensha.map((s) => `${s.name}临第${s.hitPositions.join('、')}爻（${s.meaning}）`).join('；') + '。',
        source: lw.strictClassicPriority === 'bushi' ? '《卜筮正宗·神煞辅参》' : '《黄金策》《卜筮正宗》',
        impact: 'neutral',
        highlightLines: [...new Set(hitShensha.flatMap((s) => s.hitPositions))]
      }, lw.strictClassicPriority === 'bushi' ? 540 : 480);
    }
  }

  // 依策略权重对证据链与利好/风险列表做稳定排序（默认权重下保持原有自然顺序）
  const weightsCustomized = lw.monthWeight !== 1.0 || lw.dayWeight !== 1.0 || lw.movingLineWeight !== 1.2
    || lw.xunkongPenalty !== 1.0 || lw.yuepoPenalty !== 1.0 || lw.andongBonus !== 1.0 || lw.shiYingWeight !== 1.0;
  const sortStable = (arr) => (weightsCustomized
    ? [...arr].sort((a, b) => (b.priority - a.priority) || (a.order - b.order))
    : arr);

  const evidenceChain = sortStable(evidenceEntries).map((e) => e.item);
  const favorableFactors = sortStable(favorableEntries).map((e) => e.text);
  const riskFactors = sortStable(riskEntries).map((e) => e.text);

  // 依 yingqiBias 调整应期候选优先级排序与时间窗表述
  let orderedYingqi = yingqiRaw;
  let yingqiBiasNote = '按《增删卜易》远事应年月、近事应日时均衡口径排布应期。';
  if (lw.yingqiBias === 'near_term') {
    orderedYingqi = [...yingqiRaw].sort((a, b) => ((a.pace === 'immediate' ? 0 : 1) - (b.pace === 'immediate' ? 0 : 1)) || (a.order - b.order));
    yingqiBiasNote = '当前策略偏向近期快应（near_term）：优先观察日辰冲起、值日触发之短期节点。';
  } else if (lw.yingqiBias === 'conservative') {
    orderedYingqi = [...yingqiRaw].sort((a, b) => ((a.pace === 'delayed' ? 0 : 1) - (b.pace === 'delayed' ? 0 : 1)) || (a.order - b.order));
    yingqiBiasNote = '当前策略偏向保守远期（conservative）：优先以出空填实、出月实破、冲墓定局等完整周期为验期，谨防过早定断。';
  }
  const yingqiCandidates = orderedYingqi.map(({ branch, timingRule, explanation, source, pace }) => ({
    branch,
    timingRule,
    explanation,
    source,
    pace
  }));

  // 5. 形成旗帜鲜明的定性趋势（严禁百分比打分！）
  const delta = posSignals - negSignals;
  const highPos = directness === 'cautious' ? 3.4 : directness === 'decisive' ? 2.4 : 3.0;
  const lowPos = directness === 'cautious' ? 1.4 : directness === 'decisive' ? 0.5 : 1.0;
  const lowNeg = directness === 'cautious' ? -0.6 : directness === 'decisive' ? -0.5 : -1.0;
  const highNeg = directness === 'cautious' ? -2.6 : directness === 'decisive' ? -2.4 : -3.0;
  let trend;
  if (delta >= highPos) trend = '顺势偏吉·有力可成';
  else if (delta >= lowPos) trend = '偏吉有辅·待时推进';
  else if (delta <= highNeg) trend = '克阻偏重·宜守慎防';
  else if (delta <= lowNeg) trend = '阻滞较多·先化解症结';
  else trend = '吉凶交织·成败系于关键节点';

  const catLabel = cat ? cat.name : '综合占问';
  const summaryParts = [
    `【${catLabel}】本卦《${benHex.fullName}》${bianHex ? `之《${bianHex.fullName}》` : '（六静卦）'}，属${benHex.palace}宫（${benHex.palaceElement}·${benHex.palaceRank}），主用神取「${primaryLiuqin}」${yongshenFromFushen ? `（伏藏于第${primaryLine.position}爻下）` : `（第${primaryLine.position}爻${primaryLine.ganzhi}${primaryLine.element}）`}。`,
    favorableFactors[0] ? `主要有利处：${favorableFactors[0]}。` : '盘面显性生扶助力有限，宜借时运与稳健蓄势。',
    riskFactors[0] ? `关键症结在：${riskFactors[0]}。` : '全卦无明显回头克破与强忌直冲，格局相对平稳。',
    yingqiCandidates[0] ? `核心应期线索可优先留意「${yingqiCandidates[0].branch}」对应之年月日时（${yingqiCandidates[0].timingRule}${lw.yingqiBias !== 'balanced' ? `；${lw.yingqiBias === 'near_term' ? '近期快应口径' : '保守周期口径'}` : ''}）。` : ''
  ].filter(Boolean);

  let classicalCitations;
  if (cat) {
    classicalCitations = cat.classicalMaxims.slice(0, 3);
    if (lw.strictClassicPriority === 'bushi') {
      classicalCitations = [
        { text: '用神不上卦，必向本宫纯卦寻伏神；详察飞伏生克与提挈之机。', source: '《卜筮正宗·十八问答》' },
        ...classicalCitations.slice(0, 2)
      ];
    }
  } else if (lw.strictClassicPriority === 'bushi') {
    classicalCitations = [
      { text: '卦无用神，当求伏神；察飞伏生克、参神煞象意而不夺五行主权。', source: '《卜筮正宗·十八问答》' },
      { text: '动静阴阳，反复迁变。虽万象之纷纭，须一理而融贯。', source: '《黄金策·总断千金赋》' }
    ];
  } else if (lw.strictClassicPriority === 'balanced') {
    classicalCitations = [
      { text: '吉凶神煞之多端，何如生克制化之一理。', source: '《增删卜易·序》' },
      { text: '卦无用神，当求伏神；审飞伏之生克以定隐显。', source: '《卜筮正宗》' },
      { text: '动静阴阳，反复迁变。虽万象之纷纭，须一理而融贯。', source: '《黄金策·总断千金赋》' }
    ];
  } else {
    classicalCitations = [
      { text: '吉凶神煞之多端，何如生克制化之一理。', source: '《增删卜易·序》' },
      { text: '动静阴阳，反复迁变。虽万象之纷纭，须一理而融贯。', source: '《黄金策·总断千金赋》' }
    ];
  }

  const boundaryExtra = categoryId === 'health'
    ? '【重要医学提醒】易学象数仅反映传统符号推演视角，绝不替代正规临床诊断与医嘱，身体不适请及时就医。'
    : categoryId === 'lawsuit'
      ? '【重要法律提醒】法律纠纷请以事实证据与执业律师专业意见为准，卦象仅作策略复盘参考。'
      : categoryId === 'wealth'
        ? '【重要财务提醒】投资与经营涉及真实资金风险，请基于财务数据与风控独立决策，切勿依卦象进行高杠杆投机。'
        : '【文化研习与理性边界】本断卦严格按《增删卜易》《卜筮正宗》逻辑推导，仅供传统易学研习与多视角思考，重大现实决策请结合客观事实独立判断。';

  return {
    category: cat ? { id: cat.id, name: cat.name } : { id: 'general', name: '综合占问' },
    yongshen: {
      primaryRole: primaryLiuqin,
      fromFushen: yongshenFromFushen,
      primaryPosition: primaryLine.position,
      candidatePositions: yongshenLines.map((l) => l.position),
      yuanshen: { liuqin: yuanshenLiuqin, positions: yuanshenLines.map((l) => l.position) },
      jishen: { liuqin: jishenLiuqin, positions: jishenLines.map((l) => l.position) },
      choushen: { liuqin: choushenLiuqin, positions: choushenLines.map((l) => l.position) },
      shiYingText
    },
    trend,
    summary: summaryParts.join(''),
    evidenceChain,
    favorableFactors,
    riskFactors,
    yingqiCandidates,
    yingqiBias: lw.yingqiBias,
    yingqiBiasNote,
    strictClassicPriority: lw.strictClassicPriority,
    appliedWeights: lw,
    appliedGuidelines,
    classicalCitations,
    keyCheckpoints: cat ? cat.keyCheckpoints : [],
    decisionBoundary: boundaryExtra
  };
}

/**
 * 京房纳甲六爻全链路排盘与规则事实引擎。
 * 严格遵循：index 0 = 初爻，变爻六亲依本卦本宫五行，水土共长生于申，动爻不言散。
 *
 * @param {number[]} lineValues 长度为 6 的自下而上爻值数组（6/7/8/9）
 * @param {object} calendarInfo buildCalendarInfo() 输出的历法对象
 * @param {string} [categoryId='general'] 占问类别 ID（对应 yongshen-categories.json）
 * @param {object} [strategyConfig=null] 可选策略配置对象（调控解卦权重、应期倾向与历史准则）
 * @returns {object} 完整六爻纳甲盘面、规则事实、神煞与分类诊断报告
 */
export function analyzeLiuyao(lineValues, calendarInfo, categoryId = 'general', strategyConfig = null) {
  const benBinary = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBinary = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const movingPositions = [];
  for (let i = 0; i < 6; i++) {
    if (LINE_META[lineValues[i]].isMoving) movingPositions.push(i + 1);
  }

  const benHex = HEX_BY_BINARY.get(benBinary);
  const bianHex = movingPositions.length > 0 ? HEX_BY_BINARY.get(bianBinary) : null;
  const purePalaceHex = PURE_HEX_BY_PALACE.get(benHex.palace);

  const benStatic = buildStaticNajia(benHex);
  const pureStatic = buildStaticNajia(purePalaceHex);
  // 铁律：变卦所有爻的六亲一律依本卦本宫五行装配！
  const bianStatic = bianHex ? buildStaticNajia(bianHex, benHex.palaceElement) : null;
  const liushenList = GANZHI.liushen.linesByDayStem[calendarInfo.dayStem];

  // 查缺失六亲并自本宫纯卦同位借取伏神
  const presentLiuqin = new Set(benStatic.map((r) => r.liuqin));
  const missingLiuqin = ALL_LIUQIN.filter((q) => !presentLiuqin.has(q));
  const fushenByPos = new Map();
  for (const missing of missingLiuqin) {
    const hit = pureStatic.find((r) => r.liuqin === missing);
    if (hit) fushenByPos.set(hit.position, hit);
  }

  // 月建四季五行旺衰查询表
  const seasonalByElement = {};
  for (const stage of ['旺', '相', '休', '囚', '死']) {
    seasonalByElement[calendarInfo.seasonalStrength[stage]] = stage;
  }
  const residualEl = SEASON_RESIDUAL_ELEMENT[calendarInfo.monthBranch] || null;
  const xunkongSet = new Set(calendarInfo.xunkong);

  // 第一轮：装配单爻基础属性、月日关系、动变关系与飞伏神
  const lines = benStatic.map((row, idx) => {
    const val = lineValues[idx];
    const meta = LINE_META[val];
    const isMoving = meta.isMoving;
    const monthStrength = seasonalByElement[row.element];
    const hasResidualQi = residualEl === row.element;
    const isLinYue = row.branch === calendarInfo.monthBranch;
    const isYuepo = row.branch === calendarInfo.yuepo;
    const isYuehe = LIUHE_MAP[calendarInfo.monthBranch] === row.branch;
    const monthRelation = isLinYue ? '临月建' : `月${elementAction(calendarInfo.monthElement, row.element)}`;

    const isLinRi = row.branch === calendarInfo.dayBranch;
    const isRichong = LIUCHONG_MAP[calendarInfo.dayBranch] === row.branch;
    const isRihe = LIUHE_MAP[calendarInfo.dayBranch] === row.branch;
    const dayRelation = isLinRi ? '临日建' : `日${elementAction(calendarInfo.pillars.day.element, row.element)}`;

    const monthChangsheng = CHANGSHENG_MAP[row.element][calendarInfo.monthBranch];
    const dayChangsheng = CHANGSHENG_MAP[row.element][calendarInfo.dayBranch];
    const isXunkong = xunkongSet.has(row.branch);

    // 动爻变出信息与本位回头作用
    let changed = null;
    let relations = null;
    if (isMoving && bianStatic) {
      const cRow = bianStatic[idx];
      const backAct = elementAction(cRow.element, row.element);
      const changedChangsheng = CHANGSHENG_MAP[row.element][cRow.branch];
      changed = {
        position: cRow.position,
        yinYang: cRow.yinYang,
        bit: cRow.bit,
        stem: cRow.stem,
        branch: cRow.branch,
        ganzhi: cRow.ganzhi,
        element: cRow.element,
        liuqin: cRow.liuqin
      };
      relations = {
        huitousheng: backAct === '生',
        huitouke: backAct === '克',
        huajin: JINSHEN_MAP[row.branch] === cRow.branch,
        huatui: TUISHEN_MAP[row.branch] === cRow.branch,
        huachong: LIUCHONG_MAP[row.branch] === cRow.branch,
        huahe: LIUHE_MAP[row.branch] === cRow.branch,
        huamu: changedChangsheng === '墓',
        huajue: changedChangsheng === '绝',
        huakong: xunkongSet.has(cRow.branch),
        huapo: cRow.branch === calendarInfo.yuepo,
        fuyin: cRow.branch === row.branch
      };
    }

    return {
      ...row,
      value: val,
      valueName: meta.name,
      ancientName: meta.ancientName,
      symbol: meta.symbol,
      isMoving,
      liushen: liushenList[idx],
      liushenMeaning: GANZHI.liushen.meanings[liushenList[idx]].imagery,
      monthStrength,
      hasResidualQi,
      isLinYue,
      isYuepo,
      isYuehe,
      monthRelation,
      isLinRi,
      isRichong,
      isRihe,
      dayRelation,
      monthChangsheng,
      dayChangsheng,
      isXunkong,
      xunkongType: null,
      isAndong: false,
      isRipo: false,
      dayChongNote: null,
      isStrong: false,
      fushen: null,
      changed,
      relations,
      badges: []
    };
  });

  // 第二轮：结合动爻生扶，精确判定每爻的暗动 vs 日破、旬空真假、伏神出伏条件与规则徽章
  const movingElements = new Set(lines.filter((l) => l.isMoving).map((l) => l.element));

  for (const line of lines) {
    const supportedByMoving = [...movingElements].some(
      (el) => el === line.element || GENERATES[el] === line.element
    );
    const supportedByDay = line.isLinRi || line.dayRelation === '日生' || line.dayRelation === '日扶';
    const supportedByMonth = line.isLinYue || line.monthStrength === '旺' || line.monthStrength === '相' || line.hasResidualQi;

    line.isStrong = (supportedByMonth || supportedByDay || supportedByMoving) && !line.isYuepo;

    // 严格区分：静爻日冲（旺相/余气/得生扶=暗动，休囚死绝无扶=日破）与动爻日冲（动爻不言散）
    if (line.isRichong) {
      if (line.isMoving) {
        line.dayChongNote = '日冲动爻（动爻不言散，旺相冲之愈速）';
      } else if (supportedByMonth || supportedByMoving) {
        line.isAndong = true;
        line.dayChongNote = line.isXunkong ? '冲空则实·暗动' : '旺相日冲·暗动';
      } else {
        line.isRipo = true;
        line.isStrong = false;
        line.dayChongNote = line.isXunkong ? '休囚空遭冲·日破冲散' : '休囚日冲·日破';
      }
    }

    // 旬空真假判定
    if (line.isXunkong) {
      if (line.isMoving) {
        line.xunkongType = '动空（假空）';
      } else if (line.isAndong) {
        line.xunkongType = '冲空则实（假空）';
      } else if ((supportedByMonth || supportedByDay || supportedByMoving) && !line.isYuepo && !line.isRipo) {
        line.xunkongType = '旺空/得扶（假空）';
      } else {
        line.xunkongType = '真空';
      }
    }

    // 飞伏神关系与出伏判定
    const fu = fushenByPos.get(line.position);
    if (fu) {
      const feiToFu = elementAction(line.element, fu.element);
      const relationMap = {
        生: '飞生伏(长生)',
        泄: '伏生飞(泄气)',
        克: '飞克伏(伤身)',
        耗: '伏克飞(出暴)',
        扶: '飞伏比和'
      };
      const fuStrength = seasonalByElement[fu.element];
      const fuDayAct = elementAction(calendarInfo.pillars.day.element, fu.element);
      const fuMonthGood = fuStrength === '旺' || fuStrength === '相' || fu.branch === calendarInfo.monthBranch || residualEl === fu.element;
      const fuDayGood = fu.branch === calendarInfo.dayBranch || fuDayAct === '生' || fuDayAct === '扶';
      const fuDayHurts = fuDayAct === '克' || LIUCHONG_MAP[calendarInfo.dayBranch] === fu.branch;
      const fuXunkong = xunkongSet.has(fu.branch);
      const fuYuepo = fu.branch === calendarInfo.yuepo;

      const conditions = [];
      const blockers = [];
      if (fuMonthGood) conditions.push('伏神月令旺相有气');
      if (fuDayGood) conditions.push('伏神得日辰生扶');
      if (feiToFu === '生') conditions.push('飞来生伏得长生');
      if (feiToFu === '耗' && (fuMonthGood || fuDayGood)) conditions.push('伏克飞神旺相出暴');
      if (line.isXunkong || line.isYuepo || line.isRipo || line.dayChangsheng === '墓') {
        conditions.push('飞神空破衰墓无力压伏');
      }
      if (line.isRichong) conditions.push('日辰冲克飞神提挈伏神');

      if (!fuMonthGood && !fuDayGood) blockers.push('伏神休囚无气');
      if (feiToFu === '克' && line.isStrong) blockers.push('飞神旺相克伏');
      if (feiToFu === '泄') blockers.push('伏去生飞为泄气');
      if (fuDayHurts) blockers.push('伏神遭日辰冲克');
      if (fuXunkong) blockers.push('伏神旬空');
      if (fuYuepo) blockers.push('伏神月破');

      const usable = conditions.length > 0 && !fuYuepo && !(feiToFu === '克' && line.isStrong && !fuMonthGood);
      line.fushen = {
        liuqin: fu.liuqin,
        stem: fu.stem,
        branch: fu.branch,
        ganzhi: fu.ganzhi,
        element: fu.element,
        monthStrength: fuStrength,
        relationToFei: relationMap[feiToFu],
        usable,
        conditions,
        blockers,
        emergenceTrigger: `冲克飞神「${line.branch}」之「${LIUCHONG_MAP[line.branch]}」或伏神「${fu.branch}」值日`
      };
    }

    // 汇总规则标签徽章（每枚自带古籍原典解释，供前端左盘右断悬浮考据）
    const addBadge = (code, label, tone) => {
      line.badges.push({ code, label, tone, classicNote: RULE_GLOSSARY[code] });
    };
    if (line.isYuepo) addBadge('yuepo', '月破', 'danger');
    if (line.isAndong) addBadge('andong', '暗动', 'accent');
    if (line.isRipo) addBadge('ripo', '日破', 'danger');
    if (line.isRichong && line.isMoving) addBadge('dong_bu_san', '日冲不散', 'info');
    if (line.isXunkong) {
      addBadge(
        line.xunkongType === '真空' ? 'xunkong_true' : 'xunkong_fake',
        line.xunkongType === '真空' ? '真空' : '旬空',
        line.xunkongType === '真空' ? 'danger' : 'warn'
      );
    }
    if (line.relations) {
      const r = line.relations;
      if (r.huitousheng) addBadge('huitousheng', '回头生', 'good');
      if (r.huitouke) addBadge('huitouke', '回头克', 'danger');
      if (r.huajin) addBadge('huajin', '化进神', 'good');
      if (r.huatui) addBadge('huatui', '化退神', 'warn');
      if (r.huahe) addBadge('huahe', '化合绊', 'warn');
      if (r.huachong) addBadge('huachong', '化反吟', 'danger');
      if (r.huakong) addBadge('huakong', '化空', 'warn');
      if (r.huapo) addBadge('huapo', '化破', 'danger');
      if (r.huamu) addBadge('huamu', '化墓', 'warn');
      if (r.huajue) {
        if (line.element === '土' && line.changed.branch === '巳') {
          addBadge('huajue', '土化巳(论生不绝)', 'info');
        } else {
          addBadge('huajue', '化绝', 'danger');
        }
      }
      if (r.fuyin) addBadge('fuyin', '伏吟', 'warn');
    }
    if (line.fushen) addBadge('fushen', `伏${line.fushen.liuqin}${line.fushen.branch}`, 'info');
  }

  // 全卦动静、冲合、反伏与三合局
  let chongHeTransition = null;
  if (bianHex) {
    if (benHex.isLiuchong && bianHex.isLiuchong) chongHeTransition = '六冲变六冲';
    else if (benHex.isLiuchong && bianHex.isLiuhe) chongHeTransition = '六冲变六合';
    else if (benHex.isLiuhe && bianHex.isLiuchong) chongHeTransition = '六合变六冲';
    else if (benHex.isLiuhe && bianHex.isLiuhe) chongHeTransition = '六合变六合';
  }
  const isGuaFanyin = Boolean(bianStatic) && lines.every((l, i) => LIUCHONG_MAP[l.branch] === bianStatic[i].branch);
  const isGuaFuyin = Boolean(bianStatic) && lines.every((l, i) => l.branch === bianStatic[i].branch);

  const hexPatterns = {
    isLiuchong: benHex.isLiuchong,
    isLiuhe: benHex.isLiuhe,
    changedIsLiuchong: bianHex ? bianHex.isLiuchong : false,
    changedIsLiuhe: bianHex ? bianHex.isLiuhe : false,
    chongHeTransition,
    isGuaFanyin,
    isGuaFuyin,
    movingCount: movingPositions.length,
    movingPositions,
    isStaticHexagram: movingPositions.length === 0,
    isDuFa: movingPositions.length === 1,
    duFaPosition: movingPositions.length === 1 ? movingPositions[0] : null,
    isDuJing: movingPositions.length === 5,
    duJingPosition: movingPositions.length === 5
      ? lines.find((l) => !l.isMoving).position
      : null
  };

  const shiLineObj = lines[benHex.shiLine - 1];
  const sanhe = detectSanhe(lines, calendarInfo, benHex.palaceElement, shiLineObj.element);
  const shensha = computeShensha(calendarInfo, lines);
  const diagnosis = buildLiuyaoDiagnosis({
    lines,
    calendarInfo,
    benHex,
    bianHex,
    categoryId,
    sanhe,
    hexPatterns,
    shensha,
    strategyConfig
  });

  return {
    palace: benHex.palace,
    palaceElement: benHex.palaceElement,
    palaceRank: benHex.palaceRank,
    shiLine: benHex.shiLine,
    yingLine: benHex.yingLine,
    changshengRule: '水土共长生于申（《增删卜易》六爻正统）',
    missingLiuqin,
    lines,
    patterns: hexPatterns,
    sanhe,
    shenshaNote: GANZHI.shensha.note,
    shensha,
    diagnosis,
    glossary: RULE_GLOSSARY
  };
}
