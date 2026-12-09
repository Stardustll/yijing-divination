/**
 * 易学排盘与解卦策略基线、不可篡改古法铁律、安全边界裁剪器与字段级 Diff 计算器。
 */

export const IMMUTABLE_LAWS = [
  '《周易》六十四卦卦辞、三百八十四爻辞、彖传、大小象与乾用九/坤用六原典文本绝对不可篡改',
  '京房纳甲八宫世应、天干地支装卦、变爻依本卦本宫定六亲及六神起例绝对不可篡改',
  '大衍筮法（1/16, 5/16, 7/16, 3/16）与三钱摇卦（1/8, 3/8, 3/8, 1/8）正统概率分布绝对不可篡改',
  '二十四节气精确天文交节（立春换年、十二节换月建）、紫金山天文定朔与真太阳时公式绝对不可篡改',
  '六爻、梅花易数、周易古筮三派体系严格隔离红线（梅花绝不混入六亲/六神/世应/纳甲）绝对不可篡改',
  '古礼「一事不二占」原盘锁定原则与医疗、法律、金融审慎文化边界绝对不可篡改'
];

export const FEEDBACK_TAGS = [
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
];

export const DEFAULT_STRATEGY_CONFIG = {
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

export const STRATEGY_BOUNDS = {
  castingStrategy: {
    defaultMode: { type: 'enum', enum: ['liuyao', 'meihua', 'zhouyi'], label: '默认起卦流派' },
    defaultMethodByMode: {
      liuyao: { type: 'enum', enum: ['coins', 'dayan'], label: '六爻默认起卦法' },
      meihua: { type: 'enum', enum: ['time', 'numbers', 'text'], label: '梅花默认起卦法' },
      zhouyi: { type: 'enum', enum: ['dayan', 'coins'], label: '周易古筮默认起卦法' }
    },
    categoryPreferredMode: {
      type: 'categoryMap',
      allowedCategories: [
        'wealth', 'career', 'marriage_male', 'marriage_female',
        'exam', 'health', 'travel', 'missing', 'lawsuit', 'house', 'general'
      ],
      enum: ['liuyao', 'meihua', 'zhouyi'],
      label: '占类经验推荐流派'
    },
    defaultDayBoundary: { type: 'enum', enum: ['zi_23', 'midnight_00'], label: '默认子时换日口径' },
    defaultUseTrueSolarTime: { type: 'boolean', label: '默认启用真太阳时' },
    requireQuestionClarification: { type: 'boolean', label: '起卦前强化一事一问澄清' }
  },
  liuyaoWeights: {
    monthWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '月建旺衰权重' },
    dayWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '日辰生克权重' },
    movingLineWeight: { type: 'number', min: 0.6, max: 2.2, step: 0.05, label: '动爻与动变权重' },
    xunkongPenalty: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '旬空警示权重' },
    yuepoPenalty: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '月破折损权重' },
    andongBonus: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '暗动增权系数' },
    shiYingWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '世应关系权重' },
    includeShenshaInPrompt: { type: 'boolean', label: '解卦提示词展开神煞辅参' },
    strictClassicPriority: { type: 'enum', enum: ['zengshan', 'bushi', 'balanced'], label: '六爻古籍优先口径' },
    yingqiBias: { type: 'enum', enum: ['near_term', 'balanced', 'conservative'], label: '六爻应期窗口偏好' }
  },
  meihuaWeights: {
    outcomeWeight: { type: 'number', min: 1.0, max: 2.5, step: 0.05, label: '梅花变卦结局权重' },
    processWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '梅花互卦过程权重' },
    seasonalQiWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '梅花四季卦气权重' },
    useExternalOmen: { type: 'boolean', label: '梅花纳入外应互参' },
    includeCuoZong: { type: 'boolean', label: '梅花展开错综卦旁通' }
  },
  zhouyiStrategy: {
    includeMutualAndOpposite: { type: 'boolean', label: '周易古筮附参互错综卦' },
    emphasizeXiangzhuan: { type: 'boolean', label: '周易古筮强化大小象行止' },
    gaodaoModernContext: { type: 'boolean', label: '周易古筮结合高岛切事语境' }
  },
  aiReadingStyle: {
    directness: { type: 'enum', enum: ['decisive', 'balanced', 'cautious'], label: 'AI 断语直白度' },
    classicalCitationDepth: { type: 'enum', enum: ['concise', 'standard', 'deep'], label: '古籍引证深度' },
    structureEmphasis: { type: 'stringArray', maxItems: 8, maxLength: 40, label: '解卦结构重点强调' },
    customGuidelines: {
      type: 'guidelineArray',
      maxItems: 12,
      maxRuleLength: 240,
      scopes: ['all', 'liuyao', 'meihua', 'zhouyi'],
      label: '本地验卦沉淀准则'
    }
  }
};

const CATEGORY_LABELS = {
  wealth: '求财',
  career: '事业/仕途',
  marriage_male: '感情/婚姻（男占）',
  marriage_female: '感情/婚姻（女占）',
  exam: '学业/考试',
  health: '健康/疾病',
  travel: '出行/远行',
  missing: '寻人/失物',
  lawsuit: '官司/诉讼',
  house: '房产/家宅',
  general: '综合占问'
};

const FORBIDDEN_GUIDELINE_RE = /(篡改|改写|虚构).*(卦辞|爻辞|纳甲|世应|概率|节气)|(梅花).*(混入|加入|使用).*(六亲|六神|世应|纳甲)/;

/**
 * 将基准策略配置深拷贝并补齐至完整的策略结构。
 *
 * @param {object} [baseConfig] 基础策略配置对象
 * @returns {object} 补齐全部字段的独立深拷贝配置对象
 */
function cloneFullStrategyConfig(baseConfig) {
  const base = baseConfig && typeof baseConfig === 'object' ? baseConfig : {};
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
 * @param {object} baseConfig 当前生效的基础策略配置
 * @param {object} patch 待合并校验的策略补丁对象
 * @returns {{ config: object, warnings: string[], clampedFields: Array<{ path: string, attempted: any, applied: any, reason: string }> }} 合法配置与安全裁剪报告
 */
export function validateAndClampStrategyPatch(baseConfig, patch) {
  const config = cloneFullStrategyConfig(baseConfig);
  const warnings = [];
  const clampedFields = [];

  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { config, warnings, clampedFields };
  }

  const knownSections = new Set(Object.keys(STRATEGY_BOUNDS));
  for (const key of Object.keys(patch)) {
    if (!knownSections.has(key)) {
      const reason = `禁止修改未授权或不可篡改字段：${key}`;
      warnings.push(reason);
      clampedFields.push({ path: key, attempted: patch[key], applied: undefined, reason });
    }
  }

  const applyScalarField = (section, field, spec, attempted) => {
    const path = `${section}.${field}`;
    if (spec.type === 'number') {
      const num = Number(attempted);
      if (!Number.isFinite(num)) {
        const reason = `${spec.label}（${path}）数值非法，已保持原值 ${config[section][field]}`;
        warnings.push(reason);
        clampedFields.push({ path, attempted, applied: config[section][field], reason });
        return;
      }
      const clamped = Math.round(Math.min(spec.max, Math.max(spec.min, num)) * 100) / 100;
      if (clamped !== num) {
        const reason = `${spec.label}（${path}）超出安全范围 [${spec.min}, ${spec.max}]，已由 ${num} 裁剪为 ${clamped}`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: num, applied: clamped, reason });
      }
      config[section][field] = clamped;
      return;
    }

    if (spec.type === 'enum') {
      if (!spec.enum.includes(attempted)) {
        const reason = `${spec.label}（${path}）枚举值「${attempted}」不在白名单 [${spec.enum.join(', ')}] 内，已拒收`;
        warnings.push(reason);
        clampedFields.push({ path, attempted, applied: config[section][field], reason });
        return;
      }
      config[section][field] = attempted;
      return;
    }

    if (spec.type === 'boolean') {
      if (typeof attempted !== 'boolean') {
        const reason = `${spec.label}（${path}）须为布尔值，已拒收`;
        warnings.push(reason);
        clampedFields.push({ path, attempted, applied: config[section][field], reason });
        return;
      }
      config[section][field] = attempted;
    }
  };

  // 1. castingStrategy
  if (patch.castingStrategy && typeof patch.castingStrategy === 'object') {
    const src = patch.castingStrategy;
    const bounds = STRATEGY_BOUNDS.castingStrategy;
    for (const key of Object.keys(src)) {
      if (key === 'defaultMethodByMode' && src.defaultMethodByMode && typeof src.defaultMethodByMode === 'object') {
        for (const [mKey, mVal] of Object.entries(src.defaultMethodByMode)) {
          const mSpec = bounds.defaultMethodByMode[mKey];
          const path = `castingStrategy.defaultMethodByMode.${mKey}`;
          if (!mSpec || !mSpec.enum.includes(mVal)) {
            const applied = config.castingStrategy.defaultMethodByMode[mKey];
            const reason = `流派 ${mKey} 的起卦法「${mVal}」不合法，已拒收`;
            warnings.push(reason);
            clampedFields.push({ path, attempted: mVal, applied, reason });
          } else {
            config.castingStrategy.defaultMethodByMode[mKey] = mVal;
          }
        }
      } else if (key === 'categoryPreferredMode' && src.categoryPreferredMode && typeof src.categoryPreferredMode === 'object') {
        const allowedCats = new Set(bounds.categoryPreferredMode.allowedCategories);
        const allowedModes = bounds.categoryPreferredMode.enum;
        for (const [catId, prefMode] of Object.entries(src.categoryPreferredMode)) {
          const path = `castingStrategy.categoryPreferredMode.${catId}`;
          if (!allowedCats.has(catId)) {
            const reason = `未知占问分类「${catId}」，已拒收`;
            warnings.push(reason);
            clampedFields.push({ path, attempted: prefMode, applied: undefined, reason });
          } else if (prefMode === null || prefMode === '') {
            delete config.castingStrategy.categoryPreferredMode[catId];
          } else if (!allowedModes.includes(prefMode)) {
            const applied = config.castingStrategy.categoryPreferredMode[catId];
            const reason = `占类「${catId}」的推荐流派「${prefMode}」不在白名单内，已拒收`;
            warnings.push(reason);
            clampedFields.push({ path, attempted: prefMode, applied, reason });
          } else {
            config.castingStrategy.categoryPreferredMode[catId] = prefMode;
          }
        }
      } else if (bounds[key]) {
        applyScalarField('castingStrategy', key, bounds[key], src[key]);
      } else {
        const path = `castingStrategy.${key}`;
        const reason = `未知起卦策略字段：${path}，已忽略`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: src[key], applied: undefined, reason });
      }
    }
  }

  // 2. liuyaoWeights / meihuaWeights / zhouyiStrategy
  for (const section of ['liuyaoWeights', 'meihuaWeights', 'zhouyiStrategy']) {
    const src = patch[section];
    if (!src || typeof src !== 'object') continue;
    const bounds = STRATEGY_BOUNDS[section];
    for (const [field, val] of Object.entries(src)) {
      if (bounds[field]) {
        applyScalarField(section, field, bounds[field], val);
      } else {
        const path = `${section}.${field}`;
        const reason = `未知策略字段：${path}，已忽略`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: val, applied: undefined, reason });
      }
    }
  }

  // 3. aiReadingStyle
  if (patch.aiReadingStyle && typeof patch.aiReadingStyle === 'object') {
    const src = patch.aiReadingStyle;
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
          const cleaned = [];
          const seen = new Set();
          for (const item of val) {
            const text = String(item ?? '').trim().slice(0, bounds.structureEmphasis.maxLength);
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
          const sanitized = [];
          const seenRules = new Set();
          val.forEach((entry, idx) => {
            if (!entry || typeof entry !== 'object') return;
            const rawRule = String(entry.rule ?? '').trim();
            if (!rawRule) return;
            if (FORBIDDEN_GUIDELINE_RE.test(rawRule)) {
              const reason = `准则条目触碰不可篡改古法铁律，已拦截：${rawRule.slice(0, 40)}`;
              warnings.push(reason);
              clampedFields.push({ path: `aiReadingStyle.customGuidelines[${idx}]`, attempted: rawRule, applied: null, reason });
              return;
            }
            const rule = rawRule.slice(0, gSpec.maxRuleLength);
            if (seenRules.has(rule)) return;
            seenRules.add(rule);

            let scope = String(entry.scope || 'all').trim();
            if (!gSpec.scopes.includes(scope)) {
              const reason = `准则作用域「${scope}」非法，已归一化为 all`;
              warnings.push(reason);
              clampedFields.push({ path: `aiReadingStyle.customGuidelines[${idx}].scope`, attempted: scope, applied: 'all', reason });
              scope = 'all';
            }
            const id = String(entry.id || `guide-${sanitized.length + 1}`).trim().slice(0, 48);
            const evidenceChartIds = Array.isArray(entry.evidenceChartIds)
              ? [...new Set(entry.evidenceChartIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 10)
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
 * @param {object} oldConfig 变更前策略配置
 * @param {object} newConfig 变更后策略配置
 * @returns {Array<{ path: string, label: string, before: any, after: any }>} 字段级变更清单
 */
export function computeStrategyDiff(oldConfig, newConfig) {
  const prev = cloneFullStrategyConfig(oldConfig);
  const next = cloneFullStrategyConfig(newConfig);
  const diffs = [];

  const pushIfChanged = (path, label, before, after) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      diffs.push({ path, label, before, after });
    }
  };

  // castingStrategy 标量与嵌套映射
  for (const field of ['defaultMode', 'defaultDayBoundary', 'defaultUseTrueSolarTime', 'requireQuestionClarification']) {
    pushIfChanged(
      `castingStrategy.${field}`,
      STRATEGY_BOUNDS.castingStrategy[field].label,
      prev.castingStrategy[field],
      next.castingStrategy[field]
    );
  }
  for (const mode of ['liuyao', 'meihua', 'zhouyi']) {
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

  // 三派权重/策略字段
  for (const section of ['liuyaoWeights', 'meihuaWeights', 'zhouyiStrategy']) {
    for (const [field, spec] of Object.entries(STRATEGY_BOUNDS[section])) {
      pushIfChanged(`${section}.${field}`, spec.label, prev[section][field], next[section][field]);
    }
  }

  // AI 解卦风格与自定义准则
  for (const field of ['directness', 'classicalCitationDepth', 'structureEmphasis', 'customGuidelines']) {
    pushIfChanged(
      `aiReadingStyle.${field}`,
      STRATEGY_BOUNDS.aiReadingStyle[field].label,
      prev.aiReadingStyle[field],
      next.aiReadingStyle[field]
    );
  }

  return diffs;
}
