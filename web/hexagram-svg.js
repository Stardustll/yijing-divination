/**
 * @fileoverview 高精度 SVG 卦画、古铜钱绘制与正统古籍规则注释词典。
 * 位序铁律：数组索引 0 为初爻（最底），索引 5 为上爻（最顶）；渲染时自上而下绘制。
 */

/**
 * 易学正统规则标签与古籍原典注释映射表。
 * @type {Record<string, {title: string, source: string, quote: string, desc: string}>}
 */
export const CLASSICAL_RULE_DOCS = {
  世爻: {
    title: '世爻',
    source: '《卜筮正宗·十八问答》',
    quote: '世为自己，应为他人；世旺相则己身有力，世衰空则谋事难承。',
    desc: '本卦中代表占问者自身或己方立场之核心爻位，宜旺相、得日月或用神生合。'
  },
  应爻: {
    title: '应爻',
    source: '《增删卜易·世应章》',
    quote: '世应相生相合，谋事易成；世应相克相冲，彼此难投。',
    desc: '与世爻相隔三位之对应爻，代表对方、合作方、目标单位或所赴之地。'
  },
  暗动: {
    title: '暗动',
    source: '《增删卜易·暗动章》',
    quote: '旺相静爻，日辰冲之，名为暗动；暗动者，有喜有忌，福来不知，祸来不觉。',
    desc: '静爻得月建生扶或临旺相，复逢日辰相冲，非但未散反被冲起而具有动爻之力，作用迅捷隐秘。'
  },
  日破: {
    title: '日破',
    source: '《增删卜易·日破章》',
    quote: '休囚静爻，被日辰冲之，谓之日破，犹如朽木逢斧，冲散无用。',
    desc: '静爻在月令休囚无气，又遭日辰相冲克散，当下乏力，待逢合、逢值或转旺之期方能补救。'
  },
  月破: {
    title: '月破',
    source: '《增删卜易·月破章》',
    quote: '月建冲爻为月破，目前虽破，出月不破；逢合之日、填实之期，犹可有用。',
    desc: '爻支与当令月建相冲（如寅月申爻），当月力损最重；唯旺动、临日辰或有动爻生扶者，出月或逢值合仍可应事。'
  },
  旬空: {
    title: '旬空（空亡）',
    source: '《增删卜易·旬空章》',
    quote: '旺不为空，动不为空，有日建动爻生扶者亦不为空；逢冲之日、出旬值日，实空而应。',
    desc: '地支落入日柱所属六甲旬之空亡二支。须分真空与假空：旺相或发动为假空，待出空、冲空之期可验；休囚死绝又受克为真空，终难成事。'
  },
  真空: {
    title: '真空',
    source: '《增删卜易·旬空章》',
    quote: '春土、夏金、秋木、冬火，休囚无气，又无生扶，落空者乃为真空，到底为空。',
    desc: '旬空之爻复在月日休囚死绝且无动爻生助，主事体落空难成。'
  },
  假空: {
    title: '假空',
    source: '《增删卜易·旬空章》',
    quote: '旺相之爻落空、动爻落空、伏神旺而落空，皆为假空，出空填实即应。',
    desc: '虽暂落空亡，但得月日旺相或自身发动，仅待出旬值日或日辰冲空即可发挥作用。'
  },
  冲空: {
    title: '冲空',
    source: '《增删卜易·旬空章》',
    quote: '动而逢空，冲空之日实；静而旺空，冲空亦可用。',
    desc: '旬空之爻得日辰或动爻相冲，激起其气而提前应验。'
  },
  化进神: {
    title: '化进神',
    source: '《增删卜易·进神退神章》',
    quote: '亥化子、丑化辰、寅化卯、辰化未、巳化午、未化戌、申化酉、戌化丑，皆为进神，主事体日进增旺。',
    desc: '动爻化出同五行顺进之地支，用神化进主渐入佳境、步步高升；忌神化进则须防阻滞加剧。'
  },
  化退神: {
    title: '化退神',
    source: '《增删卜易·进神退神章》',
    quote: '子化亥、辰化丑、卯化寅、未化辰、午化巳、戌化未、酉化申、丑化戌，皆为退神，吉事渐消，凶事亦减。',
    desc: '动爻化出同五行逆退之地支，主后劲不足、心意退缩或势头回落；忌神化退反主凶势渐消。'
  },
  回头生: {
    title: '回头生',
    source: '《增删卜易·动变生克章》',
    quote: '动爻变出之爻回头生本位动爻，如木动化水、火动化木，源源相资，后劲绵长。',
    desc: '变爻五行生助本位动爻，用神得之最吉，纵使目下偏弱亦得后续扶助。'
  },
  回头克: {
    title: '回头克',
    source: '《增删卜易·动变生克章》',
    quote: '动而化克，谓之回头克，如自身招损，最忌用神与世爻临之。',
    desc: '变爻五行克制本位动爻，主事态中途反噬或自我折损；若忌神化回头克则反为解忧。'
  },
  回头冲: {
    title: '化回头冲',
    source: '《增删卜易·反吟章》',
    quote: '动而化冲，如逢反覆，事多变更反复、难以一蹴而就。',
    desc: '动爻与变出之爻地支六冲，常主进退反复、去而复返或中途变卦。'
  },
  回头合: {
    title: '化回头合',
    source: '《增删卜易·六合章》',
    quote: '动而化合，谓之绊住，须待冲开之期方能动用；合而兼生则吉。',
    desc: '动爻与变出之爻地支六合，合中带生主契合稳固，合而羁绊则主暂被牵制。'
  },
  伏神: {
    title: '飞伏神',
    source: '《卜筮正宗·飞伏神章》',
    quote: '卦中缺用神，于本宫八纯首卦同位寻之，伏藏于本卦飞神之下。',
    desc: '用神不上卦时借本宫纯卦对应爻为伏神。伏神旺相、得飞神生助或日月冲飞露伏，方能出伏有用。'
  },
  入墓: {
    title: '入墓',
    source: '《增删卜易·墓库章》',
    quote: '用神入日墓、动墓、化墓，皆主暂被收藏阻滞，须待冲墓之期开库而出。',
    desc: '水土墓辰、木墓未、火墓戌、金墓丑（依《增删卜易》水土共长生于申）。入墓主困顿、收藏或隐伏，逢冲开墓则解。'
  },
  化墓: {
    title: '化墓',
    source: '《增删卜易·墓库章》',
    quote: '动而化墓，旺相则暂藏待冲，休囚则如入樊笼难伸。',
    desc: '动爻变出自身五行墓库之支，主事态暂陷停滞或被归档封存，待冲库之时方现转机。'
  },
  化绝: {
    title: '化绝',
    source: '《增删卜易·十二长生章》',
    quote: '动而化绝，若无日月生扶，主气数渐尽、难以为继。',
    desc: '动爻变出自身五行十二长生之「绝」地，气力衰减，须观是否得日月旺扶或回头生救。'
  },
  化空: {
    title: '化空',
    source: '《增删卜易·旬空章》',
    quote: '动而化空，目前虚浮未实，待出空填实之期方见真章。',
    desc: '变爻落入日辰旬空，主变化结果尚在酝酿或虚而不实，须待出旬或冲空应验。'
  },
  化破: {
    title: '化破',
    source: '《增删卜易·月破章》',
    quote: '动而化月破，变爻当月乏力，难尽生克之功。',
    desc: '变爻与月建相冲，所化之象暂难稳固落地。'
  },
  六冲卦: {
    title: '六冲卦',
    source: '《增删卜易·六冲章》',
    quote: '诸占逢六冲，吉事易散，凶事易解；近病逢冲即愈，久病逢冲则危。',
    desc: '内外三对对应爻地支皆成六冲（共十卦：八纯卦加天雷无妄、雷天大壮）。主变动迅疾、难以久守，利解困而不利长久维系。'
  },
  六合卦: {
    title: '六合卦',
    source: '《增删卜易·六合章》',
    quote: '诸占逢六合，诸事和美迟缓而久长；占婚占合伙最喜，占官司疾病则恐缠绵。',
    desc: '内外三对对应爻地支皆成六合（共八卦：否、泰、节、困、贲、旅、豫、复）。主凝聚契合、节奏偏缓。'
  },
  三合局: {
    title: '三合局',
    source: '《增删卜易·三合章》',
    quote: '申子辰合水、亥卯未合木、寅午戌合火、巳酉丑合金；合局生用则大吉，合局克用则力重。',
    desc: '由三动爻、两动加日月或一动一变加日月凝聚成五行合力，其生克力量远胜单爻。'
  },
  反吟: {
    title: '反吟',
    source: '《增删卜易·反吟伏吟章》',
    quote: '卦变反吟，事主反复无常、去而复返、成而复败。',
    desc: '本卦与变卦对应爻位地支相冲或卦象相冲，主过程波折反复。'
  },
  伏吟: {
    title: '伏吟',
    source: '《增删卜易·反吟伏吟章》',
    quote: '卦变伏吟，呻吟不展，进退两难，须待冲开方得舒展。',
    desc: '本卦与变卦对应爻地支相同，主局势胶着停滞、内耗忧虑。'
  },
  旺: {
    title: '月令当旺',
    source: '《增删卜易·四时旺相章》',
    quote: '当令者旺，我生者相，生我者休，克我者囚，我克者死。',
    desc: '爻之五行与月建同气当令，气势最盛，克他有力而不惧轻伤。'
  },
  相: {
    title: '月令得相',
    source: '《增删卜易·四时旺相章》',
    quote: '得月建相生者为相，次旺有气，堪任用神。',
    desc: '爻之五行受月建生扶，元气充足，利进取与承事。'
  },
  休: {
    title: '月令休气',
    source: '《增删卜易·四时旺相章》',
    quote: '休者退位蓄气，虽不敌旺相，得日辰动爻生扶仍可起用。',
    desc: '爻生月建而气泄暂歇，宜借日辰或动爻扶助。'
  },
  囚: {
    title: '月令囚气',
    source: '《增删卜易·四时旺相章》',
    quote: '囚者气困受制，宜静守待时或借原神通关。',
    desc: '爻克月建而力不从心，当下难以强攻。'
  },
  死: {
    title: '月令死气',
    source: '《增删卜易·四时旺相章》',
    quote: '受月建所克为死，无日辰动爻救应则乏力难兴。',
    desc: '爻受月令克制，须察日辰生扶及动爻原神能否解救。'
  },
  十二长生: {
    title: '十二长生（水土共申）',
    source: '《增删卜易·长生掌诀》',
    quote: '六爻正统遵水土共长生于申、帝旺于子、墓于辰、绝于巳，与命理火土共寅有别。',
    desc: '以日辰察爻气盛衰生旺墓绝之辅参状态，实断须与月令旺相及动变生克合参。'
  },
  乾坤无互: {
    title: '乾坤无互，互其变卦',
    source: '《梅花易数·互卦起例》',
    quote: '重乾重坤，纯阳纯阴，上下互仍为乾坤，故梅花古例以变卦取互以观中途变机。',
    desc: '当本卦为乾为天或坤为地时，依梅花正统改取变卦之二三四五爻组成互卦，以显事态中段演进。'
  },
  体用生克: {
    title: '体用五行生克',
    source: '《梅花易数·体用总诀》',
    quote: '体为主，用为事；用生体及比和为吉，体克用次吉，体生用为泄耗，用克体最忌。',
    desc: '梅花易数以无动爻之经卦为体、有动爻之经卦为用，循本卦→互卦→变卦观始中终三段生克流转。'
  },
  朱熹变占: {
    title: '朱熹《易学启蒙》变占七法',
    source: '朱熹《易学启蒙·考变占》',
    quote: '一爻变看本卦变爻辞；二爻变以上爻为主；三爻变占本之两卦辞（前十卦主贞，后十卦主悔）；四五爻变看之卦不变爻；六爻变乾用九、坤用六，余占之卦辞。',
    desc: '周易古筮严格按动爻多寡定位主占经传，不混入后世京房纳甲六亲六神。'
  }
};

const LINE_POS_NAMES = ['初', '二', '三', '四', '五', '上'];

/**
 * 按规则标签文本匹配对应古籍原典注释条目。
 * @param {string} rawLabel - 界面上展示的规则标签文本。
 * @returns {{title: string, source: string, quote: string, desc: string}} 匹配的古籍注释对象。
 */
export function lookupRuleDoc(rawLabel) {
  const clean = String(rawLabel || '').trim();
  if (CLASSICAL_RULE_DOCS[clean]) return CLASSICAL_RULE_DOCS[clean];
  const keys = Object.keys(CLASSICAL_RULE_DOCS);
  for (let i = 0; i < keys.length; i += 1) {
    if (clean.includes(keys[i])) return CLASSICAL_RULE_DOCS[keys[i]];
  }
  if (/(长生|沐浴|冠带|临官|帝旺|衰|病|墓|绝|胎|养)/.test(clean)) {
    return {
      ...CLASSICAL_RULE_DOCS['十二长生'],
      title: `十二长生 · ${clean}`
    };
  }
  return {
    title: clean || '易学规则',
    source: '传统易学排盘规则',
    quote: '观象玩辞，审时度势，须合月日动变通盘详察。',
    desc: '该标记由确定性排盘引擎按传统干支与五行生克关系直接算出，可结合左侧对应爻位与右侧推理链对照研读。'
  };
}

/**
 * 绘制高精度六爻 SVG 卦象（严格自上而下绘制第 6 爻至第 1 爻，支持动爻朱砂标记与交互联动）。
 * @param {object} options - 卦画绘制配置。
 * @param {string} [options.binary] - 6 位二进制字符串（索引 0 为初爻，'1'阳 '0'阴）。
 * @param {(number|null)[]} [options.lineValues] - 长度 6 的爻值数组（6/7/8/9 或 null 表示未摇）。
 * @param {number[]} [options.movingPositions] - 动爻位置数组（1..6）。
 * @param {'sm'|'md'|'lg'} [options.size='md'] - 尺寸档位。
 * @param {boolean} [options.showLabels=true] - 是否显示初~上爻位序。
 * @param {boolean} [options.showArrow=false] - 动爻右侧是否绘朱砂动变流向箭头。
 * @param {boolean} [options.interactive=true] - 是否绑定 data-line-pos 交互联动属性。
 * @returns {string} 可直接插入 DOM 的 SVG HTML 字符串。
 */
export function renderHexagramSvg({
  binary = '',
  lineValues = [],
  movingPositions = [],
  size = 'md',
  showLabels = true,
  showArrow = false,
  interactive = true
}) {
  const dims = size === 'sm'
    ? { barW: 72, barH: 7, rowH: 13, gap: 11, padL: showLabels ? 18 : 4, padR: 18 }
    : size === 'lg'
      ? { barW: 132, barH: 12, rowH: 23, gap: 18, padL: showLabels ? 24 : 6, padR: showArrow ? 36 : 26 }
      : { barW: 102, barH: 9, rowH: 18, gap: 14, padL: showLabels ? 20 : 6, padR: showArrow ? 32 : 24 };

  const totalW = dims.padL + dims.barW + dims.padR;
  const totalH = dims.rowH * 6 + 8;
  const halfW = (dims.barW - dims.gap) / 2;
  const movingSet = new Set(movingPositions);
  const rows = [];

  for (let idx = 5; idx >= 0; idx -= 1) {
    const pos = idx + 1;
    const visualRow = 5 - idx;
    const yCenter = 4 + visualRow * dims.rowH + dims.rowH / 2;
    const yBar = yCenter - dims.barH / 2;
    const val = lineValues[idx] ?? null;
    const bit = binary[idx];
    const hasLine = val !== null || bit === '0' || bit === '1';
    const isYang = val !== null ? (val === 7 || val === 9) : bit === '1';
    const isMoving = val === 6 || val === 9 || movingSet.has(pos);
    const markChar = val === 9 || (isMoving && isYang) ? '○' : val === 6 || (isMoving && !isYang) ? '×' : '';

    let barsSvg = '';
    if (!hasLine) {
      barsSvg = `<rect x="${dims.padL}" y="${yBar}" width="${dims.barW}" height="${dims.barH}" rx="1.5" fill="none" stroke="var(--border-strong)" stroke-dasharray="4 3" stroke-width="1" />`;
    } else if (isYang) {
      barsSvg = `<rect class="yao-bar" x="${dims.padL}" y="${yBar}" width="${dims.barW}" height="${dims.barH}" rx="1.5" />`;
    } else {
      barsSvg = `<rect class="yao-bar" x="${dims.padL}" y="${yBar}" width="${halfW}" height="${dims.barH}" rx="1.5" />`
        + `<rect class="yao-bar" x="${dims.padL + halfW + dims.gap}" y="${yBar}" width="${halfW}" height="${dims.barH}" rx="1.5" />`;
    }

    const labelSvg = showLabels
      ? `<text class="yao-pos-label" x="${dims.padL - 5}" y="${yCenter + 3.5}" text-anchor="end">${LINE_POS_NAMES[idx]}</text>`
      : '';

    const markSvg = markChar
      ? `<text class="yao-mark" x="${dims.padL + dims.barW + 8}" y="${yCenter + 4.5}" font-size="${size === 'lg' ? 14 : 12}">${markChar}</text>`
      : '';

    const arrowSvg = showArrow && isMoving
      ? `<path d="M ${dims.padL + dims.barW + 21} ${yCenter} L ${dims.padL + dims.barW + 29} ${yCenter} M ${dims.padL + dims.barW + 26} ${yCenter - 3} L ${dims.padL + dims.barW + 29.5} ${yCenter} L ${dims.padL + dims.barW + 26} ${yCenter + 3}" stroke="var(--cinnabar)" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round" />`
      : '';

    const lineAttrs = interactive ? ` data-line-pos="${pos}"` : '';
    rows.push(
      `<g class="hex-line-group${isMoving ? ' is-moving' : ''}"${lineAttrs}>`
      + `<rect class="yao-bg" x="1" y="${4 + visualRow * dims.rowH}" width="${totalW - 2}" height="${dims.rowH - 1}" rx="2" fill="transparent" />`
      + labelSvg + barsSvg + markSvg + arrowSvg
      + `</g>`
    );
  }

  return `<svg class="hex-svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" role="img" aria-label="六爻卦画">${rows.join('')}</svg>`;
}

/**
 * 绘制排盘表行内单爻微型 SVG 卦画（含朱砂动爻 ○/× 记号）。
 * @param {boolean} isYang - 是否为阳爻。
 * @param {number|null} [value=null] - 爻值（9 老阳 / 6 老阴 / 7 / 8）。
 * @returns {string} 行内单爻 SVG 字符串。
 */
export function renderInlineYaoSvg(isYang, value = null) {
  const isMoving = value === 9 || value === 6;
  const fill = isMoving ? 'var(--cinnabar)' : 'var(--ink-primary)';
  const mark = value === 9 ? '○' : value === 6 ? '×' : '';
  const bars = isYang
    ? `<rect x="2" y="5" width="46" height="6" rx="1" fill="${fill}" />`
    : `<rect x="2" y="5" width="19" height="6" rx="1" fill="${fill}" /><rect x="29" y="5" width="19" height="6" rx="1" fill="${fill}" />`;
  const markSvg = mark
    ? `<text x="53" y="12.5" font-size="12" font-family="var(--font-serif)" font-weight="700" fill="var(--cinnabar)">${mark}</text>`
    : '';
  return `<svg width="66" height="16" viewBox="0 0 66 16" aria-hidden="true">${bars}${markSvg}</svg>`;
}

/**
 * 绘制古铜钱 SVG（支持字面/阴 与 背面/阳 两种视觉呈现）。
 * @param {'背'|'字'|'待'} face - 铜钱朝向。
 * @returns {string} 古铜钱 SVG 字符串。
 */
export function renderBronzeCoinSvg(face) {
  const isBack = face === '背';
  const isIdle = face === '待';
  const outerFill = isBack ? '#B89352' : isIdle ? '#A89474' : '#9E7840';
  const innerRim = isBack ? '#D8BC84' : '#C8A76E';
  const stroke = '#5A4322';
  const holeFill = 'var(--bg-paper)';

  const glyphs = isBack
    ? `<text x="19" y="42" text-anchor="middle" font-size="11" font-family="var(--font-serif)" fill="#4A3418" font-weight="700">背</text>`
      + `<text x="61" y="42" text-anchor="middle" font-size="11" font-family="var(--font-serif)" fill="#4A3418" font-weight="700">阳</text>`
    : isIdle
      ? `<text x="40" y="21" text-anchor="middle" font-size="10" font-family="var(--font-serif)" fill="#4A3418">乾</text>`
        + `<text x="40" y="66" text-anchor="middle" font-size="10" font-family="var(--font-serif)" fill="#4A3418">坤</text>`
      : `<text x="40" y="21" text-anchor="middle" font-size="11" font-family="var(--font-serif)" fill="#3B2912" font-weight="700">易</text>`
        + `<text x="40" y="67" text-anchor="middle" font-size="11" font-family="var(--font-serif)" fill="#3B2912" font-weight="700">道</text>`
        + `<text x="60" y="43" text-anchor="middle" font-size="11" font-family="var(--font-serif)" fill="#3B2912" font-weight="700">通</text>`
        + `<text x="20" y="43" text-anchor="middle" font-size="11" font-family="var(--font-serif)" fill="#3B2912" font-weight="700">宝</text>`;

  return `<svg width="78" height="78" viewBox="0 0 80 80" aria-hidden="true">`
    + `<circle cx="40" cy="40" r="37" fill="${outerFill}" stroke="${stroke}" stroke-width="2.4" />`
    + `<circle cx="40" cy="40" r="34.2" fill="none" stroke="rgba(255,244,218,0.28)" stroke-width="0.9" />`
    + `<circle cx="40" cy="40" r="31" fill="none" stroke="${innerRim}" stroke-width="1.6" />`
    + `<rect x="29" y="29" width="22" height="22" rx="1.2" fill="${holeFill}" stroke="${stroke}" stroke-width="2" />`
    + glyphs
    + `</svg>`;
}
