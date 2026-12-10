/**
 * @fileoverview 可复用可视化策略手动微调编辑器（零外部依赖原生 ESM）。
 * 供个人「策略演进 → 手动微调」与管理后台「定向决策 → 手动策略微调」共同挂载，
 * 覆盖全部 `STRATEGY_BOUNDS` 参数、经验准则增删、古法铁律前端预校验与字段级 Diff 实时预览。
 */

import {
  CATEGORY_LABELS,
  DEFAULT_STRATEGY_CONFIG,
  STRATEGY_BOUNDS,
  computeStrategyDiff,
  validateAndClampStrategyPatch
} from './offline-engine.js';

const STRUCTURE_PRESETS = [
  '结论先行',
  '用神旺衰',
  '动变生克',
  '旬空月破',
  '伏神飞神',
  '应期推演',
  '体用生克',
  '行动建议'
];

const GUIDELINE_SCOPE_LABELS = {
  all: '全流派通用',
  liuyao: '京房六爻',
  meihua: '梅花易数',
  zhouyi: '周易古筮'
};

const LIUYAO_SLIDERS = [
  { key: 'monthWeight', label: '月建旺衰权重', hint: '控制月令对用神与动爻生扶/克泄的综合影响比重' },
  { key: 'dayWeight', label: '日辰生克权重', hint: '控制日建冲合、生克与日破对卦象的即时权重' },
  { key: 'movingLineWeight', label: '动爻生克权重', hint: '调节明动之爻与回头生克在主断中的话语权' },
  { key: 'xunkongPenalty', label: '旬空扣减权重', hint: '调节真空/假空对用神力量的折损与提醒强度' },
  { key: 'yuepoPenalty', label: '月破扣减权重', hint: '调节月破之爻受损程度与破散预警敏感度' },
  { key: 'andongBonus', label: '暗动加权系数', hint: '调节旺相静爻遇日冲成暗动时的额外强化系数' },
  { key: 'shiYingWeight', label: '世应关系权重', hint: '调节世爻与应爻生克比和在主客研判中的比重' }
];

const MEIHUA_SLIDERS = [
  { key: 'outcomeWeight', label: '变卦结局权重', hint: '调节变卦对体卦生克（最终成败）的占比' },
  { key: 'processWeight', label: '互卦过程权重', hint: '调节互卦对中间演变与隐情研判的占比' },
  { key: 'seasonalQiWeight', label: '四季卦气权重', hint: '调节旺相休囚死等月令卦气对体用强弱的修正' }
];

const SCHOOL_METHOD_OPTIONS = {
  liuyao: [
    { id: 'coins', label: '三钱摇卦' },
    { id: 'dayan', label: '大衍筮法' }
  ],
  meihua: [
    { id: 'time', label: '时间起卦' },
    { id: 'numbers', label: '报数起卦' },
    { id: 'text', label: '汉字起卦' }
  ],
  zhouyi: [
    { id: 'dayan', label: '大衍筮法' },
    { id: 'coins', label: '三钱摇卦' }
  ]
};

/**
 * 将任意策略配置归一化为完整结构（合并默认缺省字段并深拷贝）。
 * @param {object|null|undefined} config - 原始策略配置。
 * @returns {object} 归一化后的完整策略配置副本。
 */
export function normalizeEditorStrategyConfig(config) {
  const checked = validateAndClampStrategyPatch(DEFAULT_STRATEGY_CONFIG, config || {});
  return structuredClone(checked.config);
}

/**
 * 内部转义 HTML 特殊字符。
 * @param {*} raw - 待转义内容。
 * @returns {string} 转义后字符串。
 */
function esc(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * 在指定容器挂载可视化策略手动微调编辑器，返回状态读写与基线同步控制器。
 * @param {HTMLElement} containerEl - 挂载容器节点。
 * @param {object} [options] - 编辑器配置项。
 * @param {string} [options.idPrefix='se'] - 表单控件 ID 前缀（避免个人页与管理后台 ID 冲突）。
 * @param {Function} [options.formatVal] - 策略参数值中文格式化回调。
 * @param {Function} [options.getCategories] - 获取占问分类列表的回调。
 * @param {Function} [options.onChange] - 草稿变化时的通知回调 `(snapshot) => void`。
 * @returns {object} 编辑器控制器实例。
 */
export function createStrategyEditor(containerEl, options = {}) {
  const idPrefix = options.idPrefix || 'se';
  const formatVal = options.formatVal || ((v) => (typeof v === 'boolean' ? (v ? '开启' : '关闭') : String(v ?? '无')));
  const getCategories = options.getCategories || (() => Object.entries(CATEGORY_LABELS).map(([id, name]) => ({ id, name })));
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;

  let baselineConfig = normalizeEditorStrategyConfig(DEFAULT_STRATEGY_CONFIG);
  let draftConfig = structuredClone(baselineConfig);
  let lastValidation = { config: draftConfig, warnings: [], clampedFields: [] };
  let lastDiff = [];

  const buildEffectivePatch = () => {
    const patch = structuredClone(draftConfig);
    const baseCatMap = baselineConfig.castingStrategy?.categoryPreferredMode || {};
    const draftCatMap = patch.castingStrategy.categoryPreferredMode || {};
    for (const catId of Object.keys(baseCatMap)) {
      if (!draftCatMap[catId]) draftCatMap[catId] = null;
    }
    patch.castingStrategy.categoryPreferredMode = draftCatMap;
    return patch;
  };

  const recompute = () => {
    const patch = buildEffectivePatch();
    lastValidation = validateAndClampStrategyPatch(baselineConfig, patch);
    lastDiff = computeStrategyDiff(baselineConfig, lastValidation.config);
    updateDiffPanel();
    if (onChange) onChange(getState());
  };

  const getState = () => ({
    baselineConfig: structuredClone(baselineConfig),
    draftConfig: structuredClone(draftConfig),
    patch: buildEffectivePatch(),
    validatedConfig: structuredClone(lastValidation.config),
    diff: lastDiff,
    warnings: lastValidation.warnings,
    clampedFields: lastValidation.clampedFields,
    hasChanges: lastDiff.length > 0
  });

  const renderSliderGroup = (sectionKey, defs, values, boundsObj) => defs.map((item) => {
    const spec = boundsObj[item.key] || { min: 0.5, max: 2.0, step: 0.05 };
    const min = Number(spec.min ?? 0.5);
    const max = Number(spec.max ?? 2.0);
    const step = Number(spec.step ?? 0.05);
    const rawVal = Number(values[item.key] ?? DEFAULT_STRATEGY_CONFIG[sectionKey][item.key]);
    const val = Number.isFinite(rawVal) ? rawVal : 1;
    const inputId = `${idPrefix}-${sectionKey}-${item.key}`;
    return `<div class="se-slider-row">`
      + `<div class="se-slider-head">`
      + `<label class="se-field-label" for="${esc(inputId)}">${esc(item.label)}</label>`
      + `<span class="se-slider-val" data-se-val-for="${esc(sectionKey)}.${esc(item.key)}">${val.toFixed(2)}</span>`
      + `</div>`
      + `<input type="range" id="${esc(inputId)}" class="se-range-input" min="${min}" max="${max}" step="${step}" value="${val.toFixed(2)}" data-se-section="${esc(sectionKey)}" data-se-key="${esc(item.key)}">`
      + `<div class="se-slider-meta"><span>${min.toFixed(1)}</span><span class="se-hint">${esc(item.hint)}</span><span>${max.toFixed(1)}</span></div>`
      + `</div>`;
  }).join('');

  const renderSwitch = (sectionKey, key, label, checked, hint = '') => {
    const inputId = `${idPrefix}-${sectionKey}-${key}`;
    return `<label class="fl-switch-row se-switch-item" for="${esc(inputId)}">`
      + `<span class="fl-switch">`
      + `<input type="checkbox" id="${esc(inputId)}" class="fl-switch-input" data-se-bool-section="${esc(sectionKey)}" data-se-bool-key="${esc(key)}"${checked ? ' checked' : ''}>`
      + `<span class="fl-switch-track" aria-hidden="true"><span class="fl-switch-thumb"></span></span>`
      + `</span>`
      + `<span class="se-switch-text"><strong>${esc(label)}</strong>${hint ? `<small class="se-hint-block">${esc(hint)}</small>` : ''}</span>`
      + `</label>`;
  };

  const renderStructureTags = () => {
    const list = Array.isArray(draftConfig.aiReadingStyle?.structureEmphasis)
      ? draftConfig.aiReadingStyle.structureEmphasis
      : [];
    const activeSet = new Set(list);
    return `<div class="se-tag-list" data-se-emphasis-list>`
      + (list.length
        ? list.map((tag, idx) => (
          `<span class="admin-cohort-chip">${esc(tag)}<button type="button" class="admin-chip-remove" data-se-rm-emphasis="${idx}" aria-label="移除模块 ${esc(tag)}">×</button></span>`
        )).join('')
        : '<span class="box-hint">未指定重点模块（按标准全项均衡展开）</span>')
      + `</div>`
      + `<div class="se-preset-pills">`
      + STRUCTURE_PRESETS.map((preset) => (
        `<button type="button" class="filter-chip se-preset-tag${activeSet.has(preset) ? ' is-active' : ''}" data-se-toggle-emphasis="${esc(preset)}">${esc(preset)}</button>`
      )).join('')
      + `</div>`
      + `<div class="se-inline-add-row">`
      + `<input type="text" class="text-input se-emphasis-input" maxlength="20" placeholder="自定义重点强调模块（最多 8 项，如：风险底线）">`
      + `<button type="button" class="btn-outline btn-xs se-btn-add-emphasis">添加模块</button>`
      + `</div>`;
  };

  const renderGuidelinesList = () => {
    const list = Array.isArray(draftConfig.aiReadingStyle?.customGuidelines)
      ? draftConfig.aiReadingStyle.customGuidelines
      : [];
    return `<div class="se-guidelines-list">`
      + (list.length
        ? list.map((g, idx) => (
          `<div class="se-guideline-row">`
          + `<div class="se-guideline-main">`
          + `<span class="cat-pill">${esc(GUIDELINE_SCOPE_LABELS[g.scope] || g.scope || '通用')}</span>`
          + `<span class="se-guideline-text">${esc(g.rule)}</span>`
          + `</div>`
          + `<button type="button" class="btn-ghost btn-xs se-btn-rm-guideline" data-se-rm-guideline="${idx}">移除</button>`
          + `</div>`
        )).join('')
        : '<p class="box-hint" style="margin:0;">暂无自定义经验准则（最多可添加 12 条，实时受古法铁律护栏保护）。</p>')
      + `</div>`
      + `<div class="se-guideline-add-row">`
      + `<select class="select-input se-guideline-scope" aria-label="准则适用流派">`
      + Object.entries(GUIDELINE_SCOPE_LABELS).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('')
      + `</select>`
      + `<input type="text" class="text-input se-guideline-rule" maxlength="160" placeholder="输入经验断语准则（例：求财卦遇兄弟持世且动，须先提醒合伙分润与现金流风险）">`
      + `<button type="button" class="btn-outline btn-xs se-btn-add-guideline">+ 添加准则</button>`
      + `</div>`;
  };

  const updateDiffPanel = () => {
    const diffHost = containerEl.querySelector('[data-se-diff-host]');
    if (!diffHost) return;
    const warnings = lastValidation.warnings || [];
    const diffRows = lastDiff.length
      ? `<div class="opt-diff-table-wrap"><table class="opt-diff-table">`
        + `<thead><tr><th>待调整策略项（共 ${lastDiff.length} 项）</th><th>当前基线 → 微调目标值</th></tr></thead>`
        + `<tbody>${lastDiff.map((d) => (
          `<tr>`
          + `<td><strong>${esc(d.label || d.path)}</strong><div class="box-hint mono-input" style="font-size:0.72rem;">${esc(d.path)}</div></td>`
          + `<td><span class="diff-before">${esc(formatVal(d.before))}</span><span class="diff-arrow">→</span><span class="diff-after">${esc(formatVal(d.after))}</span></td>`
          + `</tr>`
        )).join('')}</tbody></table></div>`
      : '<p class="box-hint" style="margin:0;">当前参数与基线完全一致，尚未产生待保存变更；调整上方任意参数即可实时预览 Diff。</p>';

    const warnHtml = warnings.length
      ? `<div class="opt-warnings-box"><strong>古法护栏预检提示：</strong>${warnings.map(esc).join('；')}</div>`
      : '';

    diffHost.innerHTML =
      `<div class="se-diff-head">`
      + `<span class="field-label" style="margin:0;">实时变更预览（字段级 Diff）</span>`
      + `<span class="verify-status-pill ${lastDiff.length ? 'is-partial' : ''}">${lastDiff.length ? `已修改 ${lastDiff.length} 项` : '无变更'}</span>`
      + `</div>`
      + warnHtml
      + diffRows;
  };

  const render = () => {
    const cast = draftConfig.castingStrategy;
    const ly = draftConfig.liuyaoWeights;
    const mh = draftConfig.meihuaWeights;
    const zy = draftConfig.zhouyiStrategy;
    const ai = draftConfig.aiReadingStyle;
    const categories = getCategories();

    containerEl.innerHTML =
      `<div class="se-editor-root">`
      + `<div class="se-grid">`

      // 区块 1：起卦默认与历法倾向
      + `<section class="se-card">`
      + `<div class="se-card-head"><h4>一、起卦默认与占类倾向</h4><span class="box-hint">直接同步至「诚心起卦」默认面板</span></div>`
      + `<div class="se-form-grid">`
      + `<div class="field-group compact-field">`
      + `<label class="field-label" for="${esc(idPrefix)}-cast-defaultMode">默认主用流派</label>`
      + `<select id="${esc(idPrefix)}-cast-defaultMode" class="select-input" data-se-select-section="castingStrategy" data-se-select-key="defaultMode">`
      + `<option value="liuyao"${cast.defaultMode === 'liuyao' ? ' selected' : ''}>京房六爻</option>`
      + `<option value="meihua"${cast.defaultMode === 'meihua' ? ' selected' : ''}>梅花易数</option>`
      + `<option value="zhouyi"${cast.defaultMode === 'zhouyi' ? ' selected' : ''}>周易古筮</option>`
      + `</select></div>`
      + `<div class="field-group compact-field">`
      + `<label class="field-label" for="${esc(idPrefix)}-cast-defaultDayBoundary">默认子时换日口径</label>`
      + `<select id="${esc(idPrefix)}-cast-defaultDayBoundary" class="select-input" data-se-select-section="castingStrategy" data-se-select-key="defaultDayBoundary">`
      + `<option value="zi_23"${cast.defaultDayBoundary === 'zi_23' ? ' selected' : ''}>23:00 晚子时换日（古法传统）</option>`
      + `<option value="midnight_00"${cast.defaultDayBoundary === 'midnight_00' ? ' selected' : ''}>00:00 午夜换日（现代历法）</option>`
      + `</select></div>`
      + `</div>`
      + `<div class="se-form-grid is-three">`
      + ['liuyao', 'meihua', 'zhouyi'].map((modeKey) => {
        const modeTitle = modeKey === 'liuyao' ? '六爻默认起卦法' : modeKey === 'meihua' ? '梅花默认起卦法' : '周易默认起卦法';
        const curMethod = cast.defaultMethodByMode?.[modeKey] || SCHOOL_METHOD_OPTIONS[modeKey][0].id;
        return `<div class="field-group compact-field">`
          + `<label class="field-label" for="${esc(idPrefix)}-method-${modeKey}">${modeTitle}</label>`
          + `<select id="${esc(idPrefix)}-method-${modeKey}" class="select-input" data-se-method-mode="${modeKey}">`
          + SCHOOL_METHOD_OPTIONS[modeKey].map((m) => `<option value="${esc(m.id)}"${curMethod === m.id ? ' selected' : ''}>${esc(m.label)}</option>`).join('')
          + `</select></div>`;
      }).join('')
      + `</div>`
      + `<div class="se-switch-grid">`
      + renderSwitch('castingStrategy', 'defaultUseTrueSolarTime', '默认启用真太阳时校正', Boolean(cast.defaultUseTrueSolarTime), '按经度与均时差折算当地太阳时辰')
      + renderSwitch('castingStrategy', 'requireQuestionClarification', '占问含糊时主动提醒细化', Boolean(cast.requireQuestionClarification), '解卦与起卦时提示明确具体所问事项')
      + `</div>`
      + `<details class="cuo-zong-details se-cat-details">`
      + `<summary class="cuo-zong-summary">按占问分类定制推荐流派（已配 ${Object.keys(cast.categoryPreferredMode || {}).length} / ${categories.length} 类）</summary>`
      + `<div class="se-cat-map-grid">`
      + categories.map((cat) => {
        const curPref = cast.categoryPreferredMode?.[cat.id] || '';
        return `<div class="se-cat-map-item">`
          + `<span class="se-cat-name">${esc(cat.name)}</span>`
          + `<select class="select-input se-cat-select" data-se-cat-pref="${esc(cat.id)}" aria-label="${esc(cat.name)}推荐流派">`
          + `<option value=""${!curPref ? ' selected' : ''}>沿用自选</option>`
          + `<option value="liuyao"${curPref === 'liuyao' ? ' selected' : ''}>京房六爻</option>`
          + `<option value="meihua"${curPref === 'meihua' ? ' selected' : ''}>梅花易数</option>`
          + `<option value="zhouyi"${curPref === 'zhouyi' ? ' selected' : ''}>周易古筮</option>`
          + `</select></div>`;
      }).join('')
      + `</div></details>`
      + `</section>`

      // 区块 2：京房六爻权重与古籍口径
      + `<section class="se-card">`
      + `<div class="se-card-head"><h4>二、京房六爻解卦权重与口径</h4><span class="box-hint">仅调解卦侧重，不改八宫纳甲铁律</span></div>`
      + `<div class="se-sliders-grid">${renderSliderGroup('liuyaoWeights', LIUYAO_SLIDERS, ly, STRATEGY_BOUNDS.liuyaoWeights)}</div>`
      + `<div class="se-form-grid" style="margin-top:10px;">`
      + `<div class="field-group compact-field">`
      + `<label class="field-label" for="${esc(idPrefix)}-ly-classic">古籍断法口径优先级</label>`
      + `<select id="${esc(idPrefix)}-ly-classic" class="select-input" data-se-select-section="liuyaoWeights" data-se-select-key="strictClassicPriority">`
      + `<option value="zengshan"${ly.strictClassicPriority === 'zengshan' ? ' selected' : ''}>《增删卜易》优先（重实占生克）</option>`
      + `<option value="bushi"${ly.strictClassicPriority === 'bushi' ? ' selected' : ''}>《卜筮正宗》优先（重系统规范）</option>`
      + `<option value="balanced"${ly.strictClassicPriority === 'balanced' ? ' selected' : ''}>两书兼参平衡</option>`
      + `</select></div>`
      + `<div class="field-group compact-field">`
      + `<label class="field-label" for="${esc(idPrefix)}-ly-yingqi">应期推演窗口偏向</label>`
      + `<select id="${esc(idPrefix)}-ly-yingqi" class="select-input" data-se-select-section="liuyaoWeights" data-se-select-key="yingqiBias">`
      + `<option value="balanced"${ly.yingqiBias === 'balanced' ? ' selected' : ''}>平衡折中</option>`
      + `<option value="near_term"${ly.yingqiBias === 'near_term' ? ' selected' : ''}>偏近应期（先看近期冲合值日）</option>`
      + `<option value="conservative"${ly.yingqiBias === 'conservative' ? ' selected' : ''}>保守长窗（预留较宽应期周期）</option>`
      + `</select></div>`
      + `</div>`
      + `<div class="se-switch-grid">`
      + renderSwitch('liuyaoWeights', 'includeShenshaInPrompt', 'Prompt 中展开神煞参考', Boolean(ly.includeShenshaInPrompt), '默认仅作辅参，绝不凌驾月日动变主线')
      + `</div>`
      + `</section>`

      // 区块 3：梅花易数 & 周易古筮策略
      + `<section class="se-card">`
      + `<div class="se-card-head"><h4>三、梅花易数与周易古筮参数</h4><span class="box-hint">三派严守隔离，各自独立生效</span></div>`
      + `<div class="se-sliders-grid">${renderSliderGroup('meihuaWeights', MEIHUA_SLIDERS, mh, STRATEGY_BOUNDS.meihuaWeights)}</div>`
      + `<div class="se-switch-grid" style="margin-top:10px;">`
      + renderSwitch('meihuaWeights', 'useExternalOmen', '梅花·结合外应与环境象意', mh.useExternalOmen !== false)
      + renderSwitch('meihuaWeights', 'includeCuoZong', '梅花·附带错综旁通参考', mh.includeCuoZong !== false)
      + renderSwitch('zhouyiStrategy', 'emphasizeXiangzhuan', '周易·强调《大象》《小象》', zy.emphasizeXiangzhuan !== false)
      + renderSwitch('zhouyiStrategy', 'includeMutualAndOpposite', '周易·附参互卦、错卦与综卦', zy.includeMutualAndOpposite !== false)
      + renderSwitch('zhouyiStrategy', 'gaodaoModernContext', '周易·结合高岛易断现代情境', zy.gaodaoModernContext !== false)
      + `</div>`
      + `</section>`

      // 区块 4：AI 解卦风格与自定义经验准则
      + `<section class="se-card">`
      + `<div class="se-card-head"><h4>四、AI 解卦风格与自定义经验准则</h4><span class="box-hint">无需验卦样本，可直接写入个人/团队断法偏好</span></div>`
      + `<div class="se-form-grid">`
      + `<div class="field-group compact-field">`
      + `<label class="field-label" for="${esc(idPrefix)}-ai-directness">断语直白度</label>`
      + `<select id="${esc(idPrefix)}-ai-directness" class="select-input" data-se-select-section="aiReadingStyle" data-se-select-key="directness">`
      + `<option value="decisive"${ai.directness === 'decisive' ? ' selected' : ''}>直断果决（先给明晰吉凶判断）</option>`
      + `<option value="balanced"${ai.directness === 'balanced' ? ' selected' : ''}>平衡折中（结论与推演并重）</option>`
      + `<option value="cautious"${ai.directness === 'cautious' ? ' selected' : ''}>审慎提示风险（重点揭示变数）</option>`
      + `</select></div>`
      + `<div class="field-group compact-field">`
      + `<label class="field-label" for="${esc(idPrefix)}-ai-citation">古籍引证深度</label>`
      + `<select id="${esc(idPrefix)}-ai-citation" class="select-input" data-se-select-section="aiReadingStyle" data-se-select-key="classicalCitationDepth">`
      + `<option value="concise"${ai.classicalCitationDepth === 'concise' ? ' selected' : ''}>精简引证（现代白话为主）</option>`
      + `<option value="standard"${ai.classicalCitationDepth === 'standard' ? ' selected' : ''}>标准引证（关键处援引古诀）</option>`
      + `<option value="deep"${ai.classicalCitationDepth === 'deep' ? ' selected' : ''}>深度古注（逐条溯源经传原典）</option>`
      + `</select></div>`
      + `</div>`
      + `<div class="field-group compact-field" style="margin-top:8px;">`
      + `<span class="field-label">重点强调输出模块（点击预设或自定义，最多 8 项）</span>`
      + `<div data-se-emphasis-host>${renderStructureTags()}</div>`
      + `</div>`
      + `<div class="field-group compact-field" style="margin-top:10px;">`
      + `<span class="field-label">自定义经验断法准则（最多 12 条，不可触碰古法铁律）</span>`
      + `<div data-se-guidelines-host>${renderGuidelinesList()}</div>`
      + `</div>`
      + `</section>`

      + `</div>`
      + `<div class="se-diff-box" data-se-diff-host></div>`
      + `</div>`;

    recompute();
  };

  // 事件委托：只绑定一次
  containerEl.addEventListener('keydown', (evt) => {
    if (evt.key !== 'Enter') return;
    if (evt.target.matches('.se-emphasis-input')) {
      evt.preventDefault();
      containerEl.querySelector('.se-btn-add-emphasis')?.click();
    } else if (evt.target.matches('.se-guideline-rule')) {
      evt.preventDefault();
      containerEl.querySelector('.se-btn-add-guideline')?.click();
    }
  });

  containerEl.addEventListener('input', (evt) => {
    const range = evt.target.closest('.se-range-input');
    if (!range) return;
    const section = range.dataset.seSection;
    const key = range.dataset.seKey;
    const val = Number(range.value);
    draftConfig[section][key] = val;
    const labelEl = containerEl.querySelector(`[data-se-val-for="${section}.${key}"]`);
    if (labelEl) labelEl.textContent = val.toFixed(2);
    recompute();
  });

  containerEl.addEventListener('change', (evt) => {
    const sel = evt.target.closest('[data-se-select-section]');
    if (sel) {
      draftConfig[sel.dataset.seSelectSection][sel.dataset.seSelectKey] = sel.value;
      recompute();
      return;
    }
    const methodSel = evt.target.closest('[data-se-method-mode]');
    if (methodSel) {
      draftConfig.castingStrategy.defaultMethodByMode[methodSel.dataset.seMethodMode] = methodSel.value;
      recompute();
      return;
    }
    const catSel = evt.target.closest('[data-se-cat-pref]');
    if (catSel) {
      const catId = catSel.dataset.seCatPref;
      if (catSel.value) draftConfig.castingStrategy.categoryPreferredMode[catId] = catSel.value;
      else delete draftConfig.castingStrategy.categoryPreferredMode[catId];
      const summary = containerEl.querySelector('.se-cat-details .cuo-zong-summary');
      if (summary) {
        summary.textContent = `按占问分类定制推荐流派（已配 ${Object.keys(draftConfig.castingStrategy.categoryPreferredMode).length} / ${getCategories().length} 类）`;
      }
      recompute();
      return;
    }
    const boolInput = evt.target.closest('[data-se-bool-section]');
    if (boolInput) {
      draftConfig[boolInput.dataset.seBoolSection][boolInput.dataset.seBoolKey] = boolInput.checked;
      recompute();
    }
  });

  containerEl.addEventListener('click', (evt) => {
    const rmEmphasis = evt.target.closest('[data-se-rm-emphasis]');
    if (rmEmphasis) {
      const idx = Number(rmEmphasis.dataset.seRmEmphasis);
      draftConfig.aiReadingStyle.structureEmphasis.splice(idx, 1);
      containerEl.querySelector('[data-se-emphasis-host]').innerHTML = renderStructureTags();
      recompute();
      return;
    }
    const toggleEmphasis = evt.target.closest('[data-se-toggle-emphasis]');
    if (toggleEmphasis) {
      const label = toggleEmphasis.dataset.seToggleEmphasis;
      const list = draftConfig.aiReadingStyle.structureEmphasis;
      const idx = list.indexOf(label);
      if (idx >= 0) list.splice(idx, 1);
      else if (list.length < 8) list.push(label);
      containerEl.querySelector('[data-se-emphasis-host]').innerHTML = renderStructureTags();
      recompute();
      return;
    }
    if (evt.target.closest('.se-btn-add-emphasis')) {
      const input = containerEl.querySelector('.se-emphasis-input');
      const val = input?.value.trim();
      if (!val) return;
      const list = draftConfig.aiReadingStyle.structureEmphasis;
      if (!list.includes(val) && list.length < 8) list.push(val);
      containerEl.querySelector('[data-se-emphasis-host]').innerHTML = renderStructureTags();
      recompute();
      return;
    }
    const rmGuide = evt.target.closest('[data-se-rm-guideline]');
    if (rmGuide) {
      const idx = Number(rmGuide.dataset.seRmGuideline);
      draftConfig.aiReadingStyle.customGuidelines.splice(idx, 1);
      containerEl.querySelector('[data-se-guidelines-host]').innerHTML = renderGuidelinesList();
      recompute();
      return;
    }
    if (evt.target.closest('.se-btn-add-guideline')) {
      const scopeEl = containerEl.querySelector('.se-guideline-scope');
      const ruleEl = containerEl.querySelector('.se-guideline-rule');
      const rule = ruleEl?.value.trim();
      if (!rule) return;
      const scope = scopeEl?.value || 'all';
      const list = draftConfig.aiReadingStyle.customGuidelines;
      if (list.length < 12) {
        list.push({ scope, rule, evidenceChartIds: [] });
      }
      containerEl.querySelector('[data-se-guidelines-host]').innerHTML = renderGuidelinesList();
      recompute();
    }
  });

  return {
    render,
    setBaseline(config, { keepDraft = false } = {}) {
      baselineConfig = normalizeEditorStrategyConfig(config);
      if (!keepDraft) draftConfig = structuredClone(baselineConfig);
      render();
    },
    loadConfig(config) {
      draftConfig = normalizeEditorStrategyConfig(config);
      render();
    },
    resetToBaseline() {
      draftConfig = structuredClone(baselineConfig);
      render();
    },
    resetToDefault() {
      draftConfig = normalizeEditorStrategyConfig(DEFAULT_STRATEGY_CONFIG);
      render();
    },
    getState,
    getDraftConfig() {
      return structuredClone(lastValidation.config);
    }
  };
}
