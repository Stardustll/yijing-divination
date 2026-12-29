/**
 * 易学排盘与解卦策略基线、不可篡改古法铁律、安全边界裁剪器与字段级 Diff 计算器。
 */

import type {
  ClampedFieldReport,
  CustomYongshenOption,
  DivinationMode,
  GuidelineScope,
  StrategyConfig,
  StrategyDiffItem,
  StrategyValidationResult
} from './types';

export const IMMUTABLE_LAWS = [
  '《周易》六十四卦卦辞、三百八十四爻辞、彖传、大小象与乾用九/坤用六原典文本绝对不可篡改',
  '京房纳甲八宫世应、天干地支装卦、变爻依本卦本宫定六亲及六神起例绝对不可篡改',
  '大衍筮法（1/16, 5/16, 7/16, 3/16）与三钱摇卦（1/8, 3/8, 3/8, 1/8）正统概率分布绝对不可篡改',
  '二十四节气精确天文交节（立春换年、十二节换月建）、紫金山天文定朔与真太阳时公式绝对不可篡改',
  '六爻、梅花易数、周易古筮三派体系严格隔离红线（梅花绝不混入六亲/六神/世应/纳甲）绝对不可篡改',
  '古礼「一事不二占」原盘锁定原则与医疗、法律、金融审慎文化边界绝对不可篡改'
] as const;

export const FEEDBACK_TAGS_BY_MODE: Record<DivinationMode, string[]> = {
  liuyao: [
    '用神准确',
    '用神偏差',
    '应期准确',
    '应期偏早',
    '应期偏晚',
    '忽视空破',
    '忽视进退神',
    '忽视飞伏',
    '断语含糊',
    '过于乐观',
    '过于悲观',
    '流派不合',
    '细节精准'
  ],
  meihua: [
    '体用准确',
    '应期准确',
    '应期偏早',
    '应期偏晚',
    '忽视旺衰',
    '忽视体党用党',
    '外应吻合',
    '类象精准',
    '断语含糊',
    '过于乐观',
    '过于悲观',
    '流派不合',
    '细节精准'
  ],
  zhouyi: [
    '象辞切事',
    '时位精准',
    '忽视当位承乘',
    '断语含糊',
    '过于乐观',
    '过于悲观',
    '流派不合',
    '细节精准'
  ]
};

export const FEEDBACK_TAGS: string[] = [
  ...new Set([
    ...FEEDBACK_TAGS_BY_MODE.liuyao,
    ...FEEDBACK_TAGS_BY_MODE.meihua,
    ...FEEDBACK_TAGS_BY_MODE.zhouyi
  ])
];

export const FEEDBACK_TAG_GUIDE: Record<string, string> = {
  用神准确: '抓对了核心关键点（比如问钱就重点看财运、问工作就看职位，找准了主角）。',
  用神偏差: '找错了关键对象或重点（比如该看对方的却只看了自己，或没对准真正问的事）。',
  应期准确: '事情发生的时间点，刚好落在预测的时间范围里。',
  应期偏早: '事情实际发生得比预测更快、更早。',
  应期偏晚: '事情实际发生得比预测更慢、更晚，拖延了一段时间。',
  忽视空破: '（六爻进阶）没注意到关键因素暂时落空或受阻使不上劲，导致卡住或延期。',
  忽视进退神: '（六爻进阶）没看出势头是在持续变好（渐强）还是后劲不足（转弱）。',
  忽视飞伏: '（六爻进阶）表面没看出来的隐藏因素，其实在背后起了关键作用。',
  体用准确: '对“自己一方”和“外部环境/对方”的强弱与最终走向判断很准。',
  忽视旺衰: '（梅花进阶）只看了生克关系，没结合当时季节月份判断双方底气够不够强。',
  忽视体党用党: '（梅花进阶）只盯着局部变化，忽略了整体盘面上帮自己和消耗自己的力量对比。',
  外应吻合: '起卦时周围发生的小动静、环境提示，正好和后来的实际事情对上了。',
  类象精准: '对现实中人物性格、地点方位、物品特征的描述非常贴切。',
  象辞切事: '卦辞或爻辞里的道理，和自己当时的真实处境贴合得很准。',
  时位精准: '对现在该进、该退还是该等待的时机节奏把握很准。',
  忽视当位承乘: '（周易进阶）忽略了当事双方位置是否合适、上下关系顺不顺带来的隐患。',
  断语含糊: '给的结论太笼统、两头堵，没有明确说出是好是坏或该怎么办。',
  过于乐观: '把结果说得太好，对潜在风险、阻碍和不利条件提醒不够。',
  过于悲观: '把问题说得太严重，漏掉了事情转机、贵人相助或先难后易的可能。',
  流派不合: '这个问题换一种推演方法会更合适（例如具体琐事用六爻往往更细）。',
  细节精准: '过程中的关键转折、成败条件或人物细节，说得和现实高度一致。'
};

export const CUSTOM_YONGSHEN_OPTIONS: CustomYongshenOption[] = [
  { id: '世爻', label: '自身整体状态（世爻）', desc: '综合运势、自身状态、个人竞争/能力对比' },
  { id: '应爻', label: '对方 / 合作方 / 陌生人（应爻）', desc: '合伙谈判、他方态度、无特定亲属关系的他人' },
  { id: '妻财', label: '财物 / 收益 / 遗失物品 / 女友妻子（妻财）', desc: '生意资金、报酬收入、物品下落、男占感情' },
  { id: '父母', label: '文书 / 合同 / 资质 / 车房 / 长辈（父母）', desc: '签约审批、学历证书、房产车辆、父母师长' },
  { id: '子孙', label: '晚辈 / 子女 / 宠物 / 医药 / 作品（子孙）', desc: '备孕育儿、宠物、创意产出、散忧解灾' },
  { id: '官鬼', label: '职位 / 官方 / 隐患 / 男友丈夫（官鬼）', desc: '升迁仕途、官方审核、病症风波、女占感情' },
  { id: '兄弟', label: '同辈 / 朋友 / 同事 / 竞争对手（兄弟）', desc: '平辈交游、同行竞品、合伙分摊或口舌竞争' }
];

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  castingStrategy: {
    defaultMode: 'liuyao',
    defaultMethodByMode: { liuyao: 'coins', meihua: 'time', zhouyi: 'dayan' },
    categoryPreferredMode: {},
    defaultDayBoundary: 'zi_23',
    defaultUseTrueSolarTime: false,
    requireQuestionClarification: true
  },
  liuyaoWeights: {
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
  },
  meihuaWeights: {
    outcomeWeight: 1.6,
    processWeight: 1.0,
    seasonalQiWeight: 1.2,
    useExternalOmen: true,
    includeCuoZong: true
  },
  zhouyiStrategy: {
    includeMutualAndOpposite: true,
    emphasizeXiangzhuan: true,
    gaodaoModernContext: true
  },
  aiReadingStyle: {
    directness: 'balanced',
    classicalCitationDepth: 'standard',
    structureEmphasis: [],
    customGuidelines: []
  }
};

type ScalarBoundSpec =
  | { type: 'number'; min: number; max: number; step: number; label: string }
  | { type: 'enum'; enum: readonly string[]; label: string }
  | { type: 'boolean'; label: string };

export const STRATEGY_BOUNDS = {
  castingStrategy: {
    defaultMode: { type: 'enum' as const, enum: ['liuyao', 'meihua', 'zhouyi'] as const, label: '默认起卦流派' },
    defaultMethodByMode: {
      liuyao: { type: 'enum' as const, enum: ['coins', 'dayan'] as const, label: '六爻默认起卦法' },
      meihua: { type: 'enum' as const, enum: ['time', 'numbers', 'text'] as const, label: '梅花默认起卦法' },
      zhouyi: { type: 'enum' as const, enum: ['dayan', 'coins'] as const, label: '周易古筮默认起卦法' }
    },
    categoryPreferredMode: {
      type: 'categoryMap' as const,
      allowedCategories: [
        'wealth', 'career', 'relationship', 'marriage_male', 'marriage_female',
        'cooperation', 'document', 'exam', 'health', 'fertility',
        'travel', 'missing', 'competition', 'lawsuit', 'house', 'general', 'custom'
      ] as const,
      enum: ['liuyao', 'meihua', 'zhouyi'] as const,
      label: '占类经验推荐流派'
    },
    defaultDayBoundary: { type: 'enum' as const, enum: ['zi_23', 'midnight_00'] as const, label: '默认子时换日口径' },
    defaultUseTrueSolarTime: { type: 'boolean' as const, label: '默认启用真太阳时' },
    requireQuestionClarification: { type: 'boolean' as const, label: '起卦前强化一事一问澄清' }
  },
  liuyaoWeights: {
    monthWeight: { type: 'number' as const, min: 0.5, max: 2.0, step: 0.05, label: '月建旺衰权重' },
    dayWeight: { type: 'number' as const, min: 0.5, max: 2.0, step: 0.05, label: '日辰生克权重' },
    movingLineWeight: { type: 'number' as const, min: 0.6, max: 2.2, step: 0.05, label: '动爻与动变权重' },
    xunkongPenalty: { type: 'number' as const, min: 0.5, max: 2.0, step: 0.05, label: '旬空警示权重' },
    yuepoPenalty: { type: 'number' as const, min: 0.5, max: 2.0, step: 0.05, label: '月破折损权重' },
    andongBonus: { type: 'number' as const, min: 0.5, max: 2.0, step: 0.05, label: '暗动增权系数' },
    shiYingWeight: { type: 'number' as const, min: 0.5, max: 2.0, step: 0.05, label: '世应关系权重' },
    includeShenshaInPrompt: { type: 'boolean' as const, label: '解卦提示词展开神煞辅参' },
    strictClassicPriority: { type: 'enum' as const, enum: ['zengshan', 'bushi', 'balanced'] as const, label: '六爻古籍优先口径' },
    yingqiBias: { type: 'enum' as const, enum: ['near_term', 'balanced', 'conservative'] as const, label: '六爻应期窗口偏好' }
  },
  meihuaWeights: {
    outcomeWeight: { type: 'number' as const, min: 1.0, max: 2.5, step: 0.05, label: '梅花变卦结局权重' },
    processWeight: { type: 'number' as const, min: 0.5, max: 2.0, step: 0.05, label: '梅花互卦过程权重' },
    seasonalQiWeight: { type: 'number' as const, min: 0.5, max: 2.0, step: 0.05, label: '梅花四季卦气权重' },
    useExternalOmen: { type: 'boolean' as const, label: '梅花纳入外应互参' },
    includeCuoZong: { type: 'boolean' as const, label: '梅花展开错综卦旁通' }
  },
  zhouyiStrategy: {
    includeMutualAndOpposite: { type: 'boolean' as const, label: '周易古筮附参互错综卦' },
    emphasizeXiangzhuan: { type: 'boolean' as const, label: '周易古筮强化大小象行止' },
    gaodaoModernContext: { type: 'boolean' as const, label: '周易古筮结合高岛切事语境' }
  },
  aiReadingStyle: {
    directness: { type: 'enum' as const, enum: ['decisive', 'balanced', 'cautious'] as const, label: 'AI 断语直白度' },
    classicalCitationDepth: { type: 'enum' as const, enum: ['concise', 'standard', 'deep'] as const, label: '古籍引证深度' },
    structureEmphasis: { type: 'stringArray' as const, maxItems: 8, maxLength: 40, label: '解卦结构重点强调' },
    customGuidelines: {
      type: 'guidelineArray' as const,
      maxItems: 12,
      maxRuleLength: 240,
      scopes: ['all', 'liuyao', 'meihua', 'zhouyi'] as readonly GuidelineScope[],
      label: '本地验卦沉淀准则'
    }
  }
};

const CATEGORY_LABELS: Record<string, string> = {
  wealth: '求财',
  career: '事业/仕途',
  relationship: '感情关系（通用）',
  marriage_male: '感情/婚姻（男占）',
  marriage_female: '感情/婚姻（女占）',
  cooperation: '合作/人际',
  document: '文书/签约/审批',
  exam: '学业/考试',
  health: '健康/疾病',
  fertility: '孕产/子女/宠物',
  travel: '出行/远行',
  missing: '寻人/失物',
  competition: '竞赛/竞标/评比',
  lawsuit: '官司/诉讼',
  house: '房产/家宅',
  general: '综合占问',
  custom: '其他/自定义'
};

/**
 * 守卫本地准则不得触碰古法铁律或流派隔离红线的正则（core/contracts 共用单一来源）。
 */
export const FORBIDDEN_GUIDELINE_RE = /(篡改|改写|虚构).*(卦辞|爻辞|纳甲|世应|概率|节气)|(梅花).*(混入|加入|使用).*(六亲|六神|世应|纳甲)/;

/**
 * 梅花/古筮严禁混入的 10 个六爻专用术语集合。
 */
export const MEIHUA_FORBIDDEN_TERMS = [
  '纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'
] as const;

/**
 * 匹配任一跨派禁用术语的正则（供策略护栏与梅花/古筮消费端过滤复用）。
 */
export const MEIHUA_FORBIDDEN_TERM_RE = new RegExp(MEIHUA_FORBIDDEN_TERMS.join('|'));

/**
 * 将基准策略配置深拷贝并补齐至完整的策略结构。
 *
 * @param baseConfig 基础策略配置对象
 * @returns 补齐全部字段的独立深拷贝配置对象
 */
function cloneFullStrategyConfig(baseConfig?: Partial<StrategyConfig> | Record<string, unknown> | null): StrategyConfig {
  const base = (baseConfig && typeof baseConfig === 'object' ? baseConfig : {}) as Partial<StrategyConfig>;
  const d = DEFAULT_STRATEGY_CONFIG;
  return {
    castingStrategy: {
      ...d.castingStrategy,
      ...(base.castingStrategy || {}),
      defaultMethodByMode: {
        ...d.castingStrategy.defaultMethodByMode,
        ...(base.castingStrategy?.defaultMethodByMode || {})
      },
      categoryPreferredMode: {
        ...(base.castingStrategy?.categoryPreferredMode || {})
      }
    },
    liuyaoWeights: {
      ...d.liuyaoWeights,
      ...(base.liuyaoWeights || {})
    },
    meihuaWeights: {
      ...d.meihuaWeights,
      ...(base.meihuaWeights || {})
    },
    zhouyiStrategy: {
      ...d.zhouyiStrategy,
      ...(base.zhouyiStrategy || {})
    },
    aiReadingStyle: {
      ...d.aiReadingStyle,
      ...(base.aiReadingStyle || {}),
      structureEmphasis: Array.isArray(base.aiReadingStyle?.structureEmphasis)
        ? [...base.aiReadingStyle.structureEmphasis]
        : [],
      customGuidelines: Array.isArray(base.aiReadingStyle?.customGuidelines)
        ? base.aiReadingStyle.customGuidelines.map((g) => ({
            id: g.id,
            scope: g.scope,
            rule: g.rule,
            evidenceChartIds: Array.isArray(g.evidenceChartIds) ? [...g.evidenceChartIds] : []
          }))
        : []
    }
  };
}

/**
 * 校验并按安全上下界裁剪策略补丁，深度合并至基线配置，严防越界值、非法枚举或触碰不可篡改古法铁律。
 *
 * @param baseConfig 当前生效的基础策略配置
 * @param patch 待合并校验的策略补丁对象
 * @returns 合法配置与安全裁剪报告
 */
export function validateAndClampStrategyPatch(
  baseConfig: Partial<StrategyConfig> | Record<string, unknown> | null | undefined,
  patch: unknown
): StrategyValidationResult {
  const config = cloneFullStrategyConfig(baseConfig);
  const warnings: string[] = [];
  const clampedFields: ClampedFieldReport[] = [];

  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { config, warnings, clampedFields };
  }

  const patchObj = patch as Record<string, unknown>;
  const knownSections = new Set(Object.keys(STRATEGY_BOUNDS));
  for (const key of Object.keys(patchObj)) {
    if (!knownSections.has(key)) {
      const reason = `禁止修改未授权或不可篡改字段：${key}`;
      warnings.push(reason);
      clampedFields.push({ path: key, attempted: patchObj[key], applied: undefined, reason });
    }
  }

  const configMap = config as unknown as Record<string, Record<string, unknown>>;

  const applyScalarField = (section: string, field: string, spec: ScalarBoundSpec, attempted: unknown): void => {
    const path = `${section}.${field}`;
    if (spec.type === 'number') {
      const numericCandidate = typeof attempted === 'number'
        ? attempted
        : (typeof attempted === 'string' && attempted.trim() !== '' ? Number(attempted) : Number.NaN);
      if (!Number.isFinite(numericCandidate)) {
        const reason = `${spec.label}（${path}）数值非法，已保持原值 ${configMap[section][field]}`;
        warnings.push(reason);
        clampedFields.push({ path, attempted, applied: configMap[section][field], reason });
        return;
      }
      const num = numericCandidate;
      const clamped = Math.round(Math.min(spec.max, Math.max(spec.min, num)) * 100) / 100;
      if (clamped !== num) {
        const reason = `${spec.label}（${path}）超出安全范围 [${spec.min}, ${spec.max}]，已由 ${num} 裁剪为 ${clamped}`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: num, applied: clamped, reason });
      }
      configMap[section][field] = clamped;
      return;
    }

    if (spec.type === 'enum') {
      if (typeof attempted !== 'string' || !spec.enum.includes(attempted)) {
        const reason = `${spec.label}（${path}）枚举值「${attempted}」不在白名单 [${spec.enum.join(', ')}] 内，已拒收`;
        warnings.push(reason);
        clampedFields.push({ path, attempted, applied: configMap[section][field], reason });
        return;
      }
      configMap[section][field] = attempted;
      return;
    }

    if (spec.type === 'boolean') {
      if (typeof attempted !== 'boolean') {
        const reason = `${spec.label}（${path}）须为布尔值，已拒收`;
        warnings.push(reason);
        clampedFields.push({ path, attempted, applied: configMap[section][field], reason });
        return;
      }
      configMap[section][field] = attempted;
    }
  };

  if (patchObj.castingStrategy && typeof patchObj.castingStrategy === 'object') {
    const src = patchObj.castingStrategy as Record<string, unknown>;
    const bounds = STRATEGY_BOUNDS.castingStrategy;
    for (const key of Object.keys(src)) {
      if (key === 'defaultMethodByMode' && src.defaultMethodByMode && typeof src.defaultMethodByMode === 'object') {
        const methodBounds = bounds.defaultMethodByMode as Record<string, { enum: readonly string[] }>;
        for (const [mKey, mVal] of Object.entries(src.defaultMethodByMode as Record<string, unknown>)) {
          const mSpec = Object.prototype.hasOwnProperty.call(methodBounds, mKey) ? methodBounds[mKey] : undefined;
          const path = `castingStrategy.defaultMethodByMode.${mKey}`;
          if (!mSpec || typeof mVal !== 'string' || !mSpec.enum.includes(mVal)) {
            const applied = Object.prototype.hasOwnProperty.call(config.castingStrategy.defaultMethodByMode, mKey)
              ? (config.castingStrategy.defaultMethodByMode as Record<string, unknown>)[mKey]
              : undefined;
            const reason = `流派 ${mKey} 的起卦法「${mVal}」不合法，已拒收`;
            warnings.push(reason);
            clampedFields.push({ path, attempted: mVal, applied, reason });
          } else {
            (config.castingStrategy.defaultMethodByMode as Record<string, string>)[mKey] = mVal;
          }
        }
      } else if (key === 'categoryPreferredMode' && src.categoryPreferredMode && typeof src.categoryPreferredMode === 'object') {
        const allowedCats = new Set<string>(bounds.categoryPreferredMode.allowedCategories);
        const allowedModes: readonly string[] = bounds.categoryPreferredMode.enum;
        for (const [catId, prefMode] of Object.entries(src.categoryPreferredMode as Record<string, unknown>)) {
          const path = `castingStrategy.categoryPreferredMode.${catId}`;
          if (!allowedCats.has(catId)) {
            const reason = `未知占问分类「${catId}」，已拒收`;
            warnings.push(reason);
            clampedFields.push({ path, attempted: prefMode, applied: undefined, reason });
          } else if (prefMode === null || prefMode === '') {
            delete config.castingStrategy.categoryPreferredMode[catId];
          } else if (typeof prefMode !== 'string' || !allowedModes.includes(prefMode)) {
            const applied = config.castingStrategy.categoryPreferredMode[catId];
            const reason = `占类「${catId}」的推荐流派「${prefMode}」不在白名单内，已拒收`;
            warnings.push(reason);
            clampedFields.push({ path, attempted: prefMode, applied, reason });
          } else {
            config.castingStrategy.categoryPreferredMode[catId] = prefMode as DivinationMode;
          }
        }
      } else if (Object.prototype.hasOwnProperty.call(bounds, key) && key !== 'defaultMethodByMode' && key !== 'categoryPreferredMode') {
        applyScalarField('castingStrategy', key, (bounds as unknown as Record<string, ScalarBoundSpec>)[key], src[key]);
      } else {
        const path = `castingStrategy.${key}`;
        const reason = `未知起卦策略字段：${path}，已忽略`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: src[key], applied: undefined, reason });
      }
    }
  }

  for (const section of ['liuyaoWeights', 'meihuaWeights', 'zhouyiStrategy'] as const) {
    const src = patchObj[section];
    if (!src || typeof src !== 'object') continue;
    const bounds = STRATEGY_BOUNDS[section] as Record<string, ScalarBoundSpec>;
    for (const [field, val] of Object.entries(src as Record<string, unknown>)) {
      if (Object.prototype.hasOwnProperty.call(bounds, field)) {
        applyScalarField(section, field, bounds[field], val);
      } else {
        const path = `${section}.${field}`;
        const reason = `未知策略字段：${path}，已忽略`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: val, applied: undefined, reason });
      }
    }
  }

  if (patchObj.aiReadingStyle && typeof patchObj.aiReadingStyle === 'object') {
    const src = patchObj.aiReadingStyle as Record<string, unknown>;
    const bounds = STRATEGY_BOUNDS.aiReadingStyle;
    for (const [field, val] of Object.entries(src)) {
      if (field === 'directness' || field === 'classicalCitationDepth') {
        applyScalarField('aiReadingStyle', field, bounds[field], val);
      } else if (field === 'structureEmphasis') {
        if (!Array.isArray(val)) {
          const reason = 'aiReadingStyle.structureEmphasis 须为字符串数组，已拒收';
          warnings.push(reason);
          clampedFields.push({ path: 'aiReadingStyle.structureEmphasis', attempted: val, applied: config.aiReadingStyle.structureEmphasis, reason });
        } else {
          const cleaned: string[] = [];
          const seen = new Set<string>();
          for (const [itemIdx, item] of val.entries()) {
            const text = String(item ?? '').trim().slice(0, bounds.structureEmphasis.maxLength);
            if (text && MEIHUA_FORBIDDEN_TERM_RE.test(text)) {
              const reason = `解卦结构重点不得包含跨派禁用术语，已拦截：${text}`;
              warnings.push(reason);
              clampedFields.push({
                path: `aiReadingStyle.structureEmphasis[${itemIdx}]`,
                attempted: text,
                applied: null,
                reason
              });
              continue;
            }
            if (text && !seen.has(text)) {
              seen.add(text);
              cleaned.push(text);
            }
          }
          if (cleaned.length > bounds.structureEmphasis.maxItems) {
            const reason = `structureEmphasis 超过上限 ${bounds.structureEmphasis.maxItems} 条，已截断`;
            warnings.push(reason);
            clampedFields.push({
              path: 'aiReadingStyle.structureEmphasis',
              attempted: cleaned.length,
              applied: bounds.structureEmphasis.maxItems,
              reason
            });
          }
          config.aiReadingStyle.structureEmphasis = cleaned.slice(0, bounds.structureEmphasis.maxItems);
        }
      } else if (field === 'customGuidelines') {
        if (!Array.isArray(val)) {
          const reason = 'aiReadingStyle.customGuidelines 须为数组，已拒收';
          warnings.push(reason);
          clampedFields.push({ path: 'aiReadingStyle.customGuidelines', attempted: val, applied: config.aiReadingStyle.customGuidelines, reason });
        } else {
          const gSpec = bounds.customGuidelines;
          const sanitized: StrategyConfig['aiReadingStyle']['customGuidelines'] = [];
          const seenRules = new Set<string>();
          val.forEach((entry, idx) => {
            if (!entry || typeof entry !== 'object') return;
            const e = entry as Record<string, unknown>;
            const rawRule = String(e.rule ?? '').trim();
            if (!rawRule) return;
            if (FORBIDDEN_GUIDELINE_RE.test(rawRule)) {
              const reason = `准则条目触碰不可篡改古法铁律，已拦截：${rawRule.slice(0, 40)}`;
              warnings.push(reason);
              clampedFields.push({ path: `aiReadingStyle.customGuidelines[${idx}]`, attempted: rawRule, applied: null, reason });
              return;
            }
            let scope = String(e.scope || 'all').trim() as GuidelineScope;
            if (scope === 'meihua' && MEIHUA_FORBIDDEN_TERM_RE.test(rawRule)) {
              const reason = `梅花流派准则不得包含其他流派禁用术语，已拦截：${rawRule.slice(0, 40)}`;
              warnings.push(reason);
              clampedFields.push({ path: `aiReadingStyle.customGuidelines[${idx}]`, attempted: rawRule, applied: null, reason });
              return;
            }
            const rule = rawRule.slice(0, gSpec.maxRuleLength);
            if (seenRules.has(rule)) return;
            seenRules.add(rule);

            if (!gSpec.scopes.includes(scope)) {
              const reason = `准则作用域「${scope}」非法，已归一化为 all`;
              warnings.push(reason);
              clampedFields.push({ path: `aiReadingStyle.customGuidelines[${idx}].scope`, attempted: scope, applied: 'all', reason });
              scope = 'all';
            }
            const rawId = String(e.id ?? '').trim();
            const id = (rawId || `guide-${sanitized.length + 1}`).slice(0, 48);
            const evidenceChartIds = Array.isArray(e.evidenceChartIds)
              ? [...new Set(e.evidenceChartIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 10)
              : [];
            sanitized.push({ id, scope, rule, evidenceChartIds });
          });

          if (sanitized.length > gSpec.maxItems) {
            const reason = `经验准则超过上限 ${gSpec.maxItems} 条，仅保留最新 ${gSpec.maxItems} 条`;
            warnings.push(reason);
            clampedFields.push({
              path: 'aiReadingStyle.customGuidelines',
              attempted: sanitized.length,
              applied: gSpec.maxItems,
              reason
            });
          }
          config.aiReadingStyle.customGuidelines = sanitized.slice(-gSpec.maxItems);
        }
      } else {
        const path = `aiReadingStyle.${field}`;
        const reason = `未知 AI 风格字段：${path}，已忽略`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: val, applied: undefined, reason });
      }
    }
  }

  return { config, warnings, clampedFields };
}

/**
 * 计算两套策略配置之间的字段级差异数组，用于提案审阅 Diff 表与版本演进记录。
 *
 * @param oldConfig 变更前策略配置
 * @param newConfig 变更后策略配置
 * @returns 字段级变更清单
 */
export function computeStrategyDiff(
  oldConfig: Partial<StrategyConfig> | Record<string, unknown> | null | undefined,
  newConfig: Partial<StrategyConfig> | Record<string, unknown> | null | undefined
): StrategyDiffItem[] {
  const prev = cloneFullStrategyConfig(oldConfig);
  const next = cloneFullStrategyConfig(newConfig);
  const diffs: StrategyDiffItem[] = [];

  const pushIfChanged = (path: string, label: string, before: unknown, after: unknown): void => {
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      diffs.push({ path, label, before, after });
    }
  };

  for (const field of ['defaultMode', 'defaultDayBoundary', 'defaultUseTrueSolarTime', 'requireQuestionClarification'] as const) {
    pushIfChanged(
      `castingStrategy.${field}`,
      STRATEGY_BOUNDS.castingStrategy[field].label,
      prev.castingStrategy[field],
      next.castingStrategy[field]
    );
  }
  for (const mode of ['liuyao', 'meihua', 'zhouyi'] as const) {
    pushIfChanged(
      `castingStrategy.defaultMethodByMode.${mode}`,
      STRATEGY_BOUNDS.castingStrategy.defaultMethodByMode[mode].label,
      prev.castingStrategy.defaultMethodByMode[mode],
      next.castingStrategy.defaultMethodByMode[mode]
    );
  }
  const catKeys = new Set([
    ...Object.keys(prev.castingStrategy.categoryPreferredMode),
    ...Object.keys(next.castingStrategy.categoryPreferredMode)
  ]);
  for (const catId of catKeys) {
    const before = prev.castingStrategy.categoryPreferredMode[catId] ?? null;
    const after = next.castingStrategy.categoryPreferredMode[catId] ?? null;
    pushIfChanged(
      `castingStrategy.categoryPreferredMode.${catId}`,
      `占类「${CATEGORY_LABELS[catId] || catId}」经验推荐流派`,
      before,
      after
    );
  }

  for (const section of ['liuyaoWeights', 'meihuaWeights', 'zhouyiStrategy'] as const) {
    const bounds = STRATEGY_BOUNDS[section] as Record<string, { label: string }>;
    const prevSec = prev[section] as unknown as Record<string, unknown>;
    const nextSec = next[section] as unknown as Record<string, unknown>;
    for (const [field, spec] of Object.entries(bounds)) {
      pushIfChanged(`${section}.${field}`, spec.label, prevSec[field], nextSec[field]);
    }
  }

  for (const field of ['directness', 'classicalCitationDepth', 'structureEmphasis', 'customGuidelines'] as const) {
    pushIfChanged(
      `aiReadingStyle.${field}`,
      STRATEGY_BOUNDS.aiReadingStyle[field].label,
      prev.aiReadingStyle[field],
      next.aiReadingStyle[field]
    );
  }

  return diffs;
}
