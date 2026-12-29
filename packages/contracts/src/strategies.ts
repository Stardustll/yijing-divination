import { z } from 'zod';
import {
  CategoryIdSchema,
  DayBoundarySchema,
  DivinationModeSchema,
  IsoDateTimeSchema
} from './common.js';

/**
 * Six immutable classical divination invariants that strategies and optimizers may never override.
 */
export const IMMUTABLE_LAWS = [
  '《周易》六十四卦卦辞、三百八十四爻辞、彖传、大小象与乾用九/坤用六原典文本绝对不可篡改',
  '京房纳甲八宫世应、天干地支装卦、变爻依本卦本宫定六亲及六神起例绝对不可篡改',
  '大衍筮法（1/16, 5/16, 7/16, 3/16）与三钱摇卦（1/8, 3/8, 3/8, 1/8）正统概率分布绝对不可篡改',
  '二十四节气精确天文交节（立春换年、十二节换月建）、紫金山天文定朔与真太阳时公式绝对不可篡改',
  '六爻、梅花易数、周易古筮三派体系严格隔离红线（梅花绝不混入六亲/六神/世应/纳甲）绝对不可篡改',
  '古礼「一事不二占」原盘锁定原则与医疗、法律、金融审慎文化边界绝对不可篡改'
] as const;

/**
 * Ten Liuyao-only terms strictly forbidden in Meihua (and Zhouyi) prompt/guideline output.
 */
export const MEIHUA_FORBIDDEN_TERMS = [
  '纳甲', '世应', '六亲', '六神', '用神', '忌神', '三合', '伏神', '旬空', '月破'
] as const;

/**
 * Compiled pattern matching any forbidden cross-school term.
 */
export const MEIHUA_FORBIDDEN_TERM_PATTERN = new RegExp(MEIHUA_FORBIDDEN_TERMS.join('|'));

/**
 * Pattern guarding custom guidelines against violating immutable classical laws or school isolation.
 */
export const FORBIDDEN_GUIDELINE_PATTERN =
  /(篡改|改写|虚构).*(卦辞|爻辞|纳甲|世应|概率|节气)|(梅花).*(混入|加入|使用).*(六亲|六神|世应|纳甲)/;

/**
 * Casting preference sub-strategy with exact bounds matching strategy-schema.mjs.
 */
export const CastingStrategySchema = z.object({
  defaultMode: DivinationModeSchema,
  defaultMethodByMode: z.object({
    liuyao: z.enum(['coins', 'dayan']),
    meihua: z.enum(['time', 'numbers', 'text']),
    zhouyi: z.enum(['dayan', 'coins'])
  }).strict(),
  categoryPreferredMode: z.record(CategoryIdSchema, DivinationModeSchema),
  defaultDayBoundary: DayBoundarySchema,
  defaultUseTrueSolarTime: z.boolean(),
  requireQuestionClarification: z.boolean()
}).strict();
export type CastingStrategy = z.infer<typeof CastingStrategySchema>;

/**
 * Liuyao classical weight parameters with strict clamped numeric bounds.
 */
export const LiuyaoWeightsSchema = z.object({
  monthWeight: z.number().min(0.5).max(2.0),
  dayWeight: z.number().min(0.5).max(2.0),
  movingLineWeight: z.number().min(0.6).max(2.2),
  xunkongPenalty: z.number().min(0.5).max(2.0),
  yuepoPenalty: z.number().min(0.5).max(2.0),
  andongBonus: z.number().min(0.5).max(2.0),
  shiYingWeight: z.number().min(0.5).max(2.0),
  includeShenshaInPrompt: z.boolean(),
  strictClassicPriority: z.enum(['zengshan', 'bushi', 'balanced']),
  yingqiBias: z.enum(['near_term', 'balanced', 'conservative'])
}).strict();
export type LiuyaoWeights = z.infer<typeof LiuyaoWeightsSchema>;

/**
 * Meihua Yishu weight parameters with strict clamped numeric bounds.
 */
export const MeihuaWeightsSchema = z.object({
  outcomeWeight: z.number().min(1.0).max(2.5),
  processWeight: z.number().min(0.5).max(2.0),
  seasonalQiWeight: z.number().min(0.5).max(2.0),
  useExternalOmen: z.boolean(),
  includeCuoZong: z.boolean()
}).strict();
export type MeihuaWeights = z.infer<typeof MeihuaWeightsSchema>;

/**
 * Zhouyi classical divination strategy switches.
 */
export const ZhouyiStrategySchema = z.object({
  includeMutualAndOpposite: z.boolean(),
  emphasizeXiangzhuan: z.boolean(),
  gaodaoModernContext: z.boolean()
}).strict();
export type ZhouyiStrategy = z.infer<typeof ZhouyiStrategySchema>;

/**
 * Target school scope for a user-distilled empirical guideline.
 */
export const CustomGuidelineScopeSchema = z.enum(['all', 'liuyao', 'meihua', 'zhouyi']);
export type CustomGuidelineScope = z.infer<typeof CustomGuidelineScopeSchema>;

/**
 * Individual empirical guideline entry backed by verified reading evidence.
 */
export const CustomGuidelineSchema = z.object({
  id: z.string().trim().min(1).max(48),
  scope: CustomGuidelineScopeSchema,
  rule: z.string().trim().min(1).max(240),
  evidenceChartIds: z.array(z.string().trim().min(1).max(64)).max(10).default([])
}).strict().superRefine((g, ctx) => {
  if (FORBIDDEN_GUIDELINE_PATTERN.test(g.rule)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['rule'],
      message: '准则条目触碰不可篡改古法铁律或流派隔离红线'
    });
  } else if (g.scope === 'meihua' && MEIHUA_FORBIDDEN_TERM_PATTERN.test(g.rule)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['rule'],
      message: '梅花流派准则不得包含其他流派禁用术语'
    });
  }
});
export type CustomGuideline = z.infer<typeof CustomGuidelineSchema>;

/**
 * AI reading presentation style and verified experience rules.
 */
export const AiReadingStyleSchema = z.object({
  directness: z.enum(['decisive', 'balanced', 'cautious']),
  classicalCitationDepth: z.enum(['concise', 'standard', 'deep']),
  structureEmphasis: z.array(
    z.string().trim().min(1).max(40).refine(
      (item) => !MEIHUA_FORBIDDEN_TERM_PATTERN.test(item),
      { message: '结构重点不得包含跨派禁用术语' }
    )
  ).max(8),
  customGuidelines: z.array(CustomGuidelineSchema).max(12)
}).strict();
export type AiReadingStyle = z.infer<typeof AiReadingStyleSchema>;

/**
 * Complete strategy configuration with strict section bounds matching strategy-schema.mjs.
 */
export const StrategyConfigSchema = z.object({
  castingStrategy: CastingStrategySchema,
  liuyaoWeights: LiuyaoWeightsSchema,
  meihuaWeights: MeihuaWeightsSchema,
  zhouyiStrategy: ZhouyiStrategySchema,
  aiReadingStyle: AiReadingStyleSchema
}).strict();
export type StrategyConfig = z.infer<typeof StrategyConfigSchema>;

/**
 * Deep-partial strategy patch payload for manual tuning and optimization proposals.
 */
export const StrategyConfigPatchSchema = z.object({
  castingStrategy: CastingStrategySchema.partial().extend({
    defaultMethodByMode: CastingStrategySchema.shape.defaultMethodByMode.partial().optional(),
    categoryPreferredMode: z.record(CategoryIdSchema, DivinationModeSchema.nullable()).optional()
  }).strict().optional(),
  liuyaoWeights: LiuyaoWeightsSchema.partial().strict().optional(),
  meihuaWeights: MeihuaWeightsSchema.partial().strict().optional(),
  zhouyiStrategy: ZhouyiStrategySchema.partial().strict().optional(),
  aiReadingStyle: AiReadingStyleSchema.partial().strict().optional()
}).strict();
export type StrategyConfigPatch = z.infer<typeof StrategyConfigPatchSchema>;

/**
 * Canonical baseline v1 strategy configuration.
 */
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

/**
 * Field-level diff entry comparing two strategy versions.
 */
export const StrategyDiffItemSchema = z.object({
  path: z.string().min(1),
  label: z.string(),
  before: z.unknown(),
  after: z.unknown()
});
export type StrategyDiffItem = z.infer<typeof StrategyDiffItemSchema>;

/**
 * Persisted versioned strategy profile record.
 */
export const StrategyProfileRecordSchema = z.object({
  id: z.number().int().positive(),
  ownerId: z.string().min(1).max(128).optional(),
  version: z.number().int().positive(),
  name: z.string().min(1).max(120),
  isActive: z.boolean(),
  parentVersionId: z.number().int().positive().nullable(),
  config: StrategyConfigSchema,
  changeSummary: z.string().max(500),
  rationale: z.string().max(4000),
  evidenceChartIds: z.array(z.string().min(1).max(64)),
  createdBy: z.string().min(1).max(128),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  syncSeq: z.number().int().nonnegative().optional()
});
export type StrategyProfileRecord = z.infer<typeof StrategyProfileRecordSchema>;

/**
 * Scope type for an optimization run (personal self-optimization vs admin cohort).
 */
export const OptimizationScopeTypeSchema = z.enum(['self', 'admin_cohort']);
export type OptimizationScopeType = z.infer<typeof OptimizationScopeTypeSchema>;

/**
 * Deployment target scope for admin-level strategy updates.
 */
export const OptimizationTargetScopeSchema = z.enum([
  'global_default',
  'selected_users',
  'all_users'
]);
export type OptimizationTargetScope = z.infer<typeof OptimizationTargetScopeSchema>;

/**
 * Lifecycle state of a strategy optimization run.
 */
export const OptimizationStatusSchema = z.enum([
  'proposed',
  'applied',
  'rolled_back',
  'rejected'
]);
export type OptimizationStatus = z.infer<typeof OptimizationStatusSchema>;

/**
 * Analyzer engine that produced a strategy optimization proposal.
 */
export const OptimizationAnalyzerModeSchema = z.enum(['ai', 'statistical', 'manual']);
export type OptimizationAnalyzerMode = z.infer<typeof OptimizationAnalyzerModeSchema>;

/**
 * Persisted strategy optimization run record.
 */
export const OptimizationRunRecordSchema = z.object({
  id: z.number().int().positive(),
  ownerId: z.string().min(1).max(128),
  triggerType: z.string().min(1).max(64),
  analyzerMode: OptimizationAnalyzerModeSchema,
  scopeType: OptimizationScopeTypeSchema,
  targetScope: OptimizationTargetScopeSchema.nullable(),
  selectedUserIds: z.array(z.string().min(1).max(128)),
  selectedChartIds: z.array(z.string().min(1).max(64)),
  sampleCount: z.number().int().nonnegative(),
  metrics: z.record(z.unknown()),
  diagnosisMarkdown: z.string(),
  proposedConfig: StrategyConfigSchema,
  diff: z.array(StrategyDiffItemSchema),
  rationale: z.string(),
  evidenceChartIds: z.array(z.string().min(1).max(64)),
  appliedStrategyId: z.number().int().positive().nullable(),
  status: OptimizationStatusSchema,
  createdAt: IsoDateTimeSchema,
  resolvedAt: IsoDateTimeSchema.nullable(),
  operatorUsername: z.string().max(64).nullable().optional(),
  operatorDisplayName: z.string().max(64).nullable().optional()
});
export type OptimizationRunRecord = z.infer<typeof OptimizationRunRecordSchema>;

/**
 * Server-pushed strategy deployment receipt delivered to synced clients.
 */
export const StrategyDeploymentRecordSchema = z.object({
  revision: z.number().int().positive(),
  ownerId: z.string().min(1).max(128).optional(),
  strategy: StrategyProfileRecordSchema
});
export type StrategyDeploymentRecord = z.infer<typeof StrategyDeploymentRecordSchema>;

/**
 * Request body for manual personal strategy tuning.
 */
export const UpdateStrategyRequestSchema = z.object({
  patch: StrategyConfigPatchSchema.optional(),
  config: StrategyConfigSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  changeSummary: z.string().trim().max(500).optional(),
  rationale: z.string().trim().max(4000).optional(),
  evidenceChartIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  recordProposal: z.boolean().default(false)
}).refine((val) => Boolean(val.patch || val.config), {
  message: '策略更新请求必须提供 patch 或 config'
});
export type UpdateStrategyRequest = z.infer<typeof UpdateStrategyRequestSchema>;

/**
 * Request body to trigger a personal strategy optimization run.
 */
export const RunOptimizationRequestSchema = z.object({
  triggerType: z.enum(['manual', 'verification_prompt']).default('manual'),
  apply: z.boolean().default(false),
  preferAi: z.boolean().default(true),
  focusNote: z.string().trim().max(500).default(''),
  aiConfigId: z.number().int().positive().optional()
});
export type RunOptimizationRequest = z.infer<typeof RunOptimizationRequestSchema>;
