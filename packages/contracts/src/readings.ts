import { z } from 'zod';
import { EARTHLY_BRANCH_SET, SEXAGENARY_CYCLE_SET } from '@yijing/core/calendar';
import {
  CastingMethodSchema,
  CategoryIdSchema,
  DayBoundarySchema,
  DivinationModeSchema,
  IsoDateTimeSchema
} from './common.js';

export {
  CastingMethodSchema,
  CategoryIdSchema,
  DayBoundarySchema,
  DivinationModeSchema
};
export type {
  CastingMethod,
  CategoryId,
  DayBoundary,
  DivinationMode
} from './common.js';

/**
 * Valid manual line numeric values (6=old yin, 7=young yang, 8=young yin, 9=old yang).
 */
export const LineValueSchema = z.union([
  z.literal(6),
  z.literal(7),
  z.literal(8),
  z.literal(9)
]);
export type LineValue = z.infer<typeof LineValueSchema>;

/**
 * Custom primary yongshen selector for Liuyao custom-category readings.
 */
export const CustomYongshenSchema = z.enum([
  '世爻',
  '应爻',
  '妻财',
  '父母',
  '子孙',
  '官鬼',
  '兄弟'
]);
export type CustomYongshen = z.infer<typeof CustomYongshenSchema>;

/**
 * Verification outcome status for a reading.
 */
export const VerificationOutcomeSchema = z.enum([
  'pending',
  'accurate',
  'partial',
  'inaccurate'
]);
export type VerificationOutcome = z.infer<typeof VerificationOutcomeSchema>;

/**
 * Timing accuracy alignment between predicted yingqi and actual occurrence.
 */
export const TimingMatchSchema = z.enum([
  'early',
  'exact',
  'late',
  'missed',
  'na'
]);
export type TimingMatch = z.infer<typeof TimingMatchSchema>;

/**
 * School-scoped canonical verification feedback tags re-exported from `@yijing/core/strategy`.
 */
export { FEEDBACK_TAGS, FEEDBACK_TAGS_BY_MODE } from '@yijing/core/strategy';
import { FEEDBACK_TAGS as CORE_FEEDBACK_TAGS } from '@yijing/core/strategy';

export const FeedbackTagSchema = z.enum(CORE_FEEDBACK_TAGS as [string, ...string[]]);
export type FeedbackTag = z.infer<typeof FeedbackTagSchema>;

/**
 * Normalized token usage metadata attached to an AI interpretation turn.
 */
export const AiUsageTokensSchema = z.object({
  promptTokens: z.number().int().nonnegative().nullable().optional(),
  completionTokens: z.number().int().nonnegative().nullable().optional(),
  totalTokens: z.number().int().nonnegative().nullable().optional(),
  reasoningTokens: z.number().int().nonnegative().nullable().optional()
});
export type AiUsageTokens = z.infer<typeof AiUsageTokensSchema>;

/**
 * Persisted verification feedback record linked to a reading by chartId.
 */
export const VerificationRecordSchema = z.object({
  chartId: z.string().min(1).max(64),
  ownerId: z.string().min(1).max(128).optional(),
  outcome: VerificationOutcomeSchema,
  accuracyScore: z.number().int().min(1).max(5).nullable(),
  timingMatch: TimingMatchSchema,
  actualEvent: z.string().max(4000),
  feedbackTags: z.array(z.string().trim().min(1).max(40)).max(20),
  userNotes: z.string().max(4000),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable().optional(),
  syncSeq: z.number().int().nonnegative().optional()
});
export type VerificationRecord = z.infer<typeof VerificationRecordSchema>;

/**
 * Request body to create or update verification feedback for a reading.
 */
export const UpsertVerificationRequestSchema = z.object({
  outcome: VerificationOutcomeSchema.default('pending'),
  accuracyScore: z.number().int().min(1).max(5).nullable().optional(),
  timingMatch: TimingMatchSchema.default('na'),
  actualEvent: z.string().trim().max(4000).default(''),
  feedbackTags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  userNotes: z.string().trim().max(4000).default('')
});
export type UpsertVerificationRequest = z.infer<typeof UpsertVerificationRequestSchema>;

/**
 * Role for a persisted AI interpretation conversation turn.
 */
export const AiInterpretationRoleSchema = z.enum(['user', 'assistant', 'system']);
export type AiInterpretationRole = z.infer<typeof AiInterpretationRoleSchema>;

/**
 * Persisted AI interpretation / follow-up turn linked to a reading.
 */
export const AiInterpretationRecordSchema = z.object({
  id: z.number().int().positive(),
  ownerId: z.string().min(1).max(128).optional(),
  clientUid: z.string().min(1).max(128).nullable(),
  chartId: z.string().min(1).max(64),
  role: AiInterpretationRoleSchema,
  content: z.string(),
  providerName: z.string().max(120),
  model: z.string().max(160),
  strategyVersionId: z.number().int().positive().nullable(),
  strategyVersion: z.number().int().positive().nullable().optional(),
  promptSnapshot: z.string().nullable(),
  usage: AiUsageTokensSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  syncSeq: z.number().int().nonnegative().optional()
});
export type AiInterpretationRecord = z.infer<typeof AiInterpretationRecordSchema>;

/**
 * Persisted reading summary / record in the readings ledger.
 */
export const ReadingRecordSchema = z.object({
  chartId: z.string().min(1).max(64),
  ownerId: z.string().min(1).max(128).optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable().optional(),
  syncSeq: z.number().int().nonnegative().optional(),
  mode: DivinationModeSchema,
  method: CastingMethodSchema,
  question: z.string().max(1000),
  categoryId: CategoryIdSchema,
  categoryName: z.string().min(1).max(64),
  benName: z.string().max(64),
  bianName: z.string().max(64),
  ruleSummary: z.string().max(4000),
  strategyVersionId: z.number().int().positive().nullable(),
  strategyVersion: z.number().int().positive().nullable().optional(),
  strategyName: z.string().max(120).nullable().optional(),
  interpretationCount: z.number().int().nonnegative().optional(),
  hasAiInterpretation: z.boolean().optional(),
  followUpCount: z.number().int().nonnegative().optional(),
  starred: z.boolean().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  remindAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  verification: VerificationRecordSchema.nullable().optional(),
  chart: z.record(z.unknown()).optional()
});
export type ReadingRecord = z.infer<typeof ReadingRecordSchema>;

/**
 * Partial metadata update payload for starring, tagging, or scheduling a reading review reminder.
 */
export const UpdateReadingMetaRequestSchema = z.object({
  starred: z.boolean().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  remindAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional()
});
export type UpdateReadingMetaRequest = z.infer<typeof UpdateReadingMetaRequestSchema>;

/**
 * 校验干支字段为六十甲子中真实存在的合法组合（拒绝仅单字存在但非六十甲子的伪干支）。
 *
 * @param label 柱位名称（年/月/日/时）
 * @returns 干支字符串校验 Schema
 */
function ganzhiPairSchema(label: string) {
  return z.string().trim().refine(
    (value) => SEXAGENARY_CYCLE_SET.has(value),
    { message: `${label}干支须为六十甲子合法组合` }
  );
}

/**
 * Classical Ganzhi override used when reproducing historical divination cases (matching calendar.mjs).
 */
export const GanzhiOverrideSchema = z.object({
  yearGanZhi: ganzhiPairSchema('年').optional(),
  monthBranch: z.string().trim().refine(
    (value) => EARTHLY_BRANCH_SET.has(value),
    { message: '月建须为合法地支字符' }
  ).optional(),
  monthGanZhi: ganzhiPairSchema('月').optional(),
  dayGanZhi: ganzhiPairSchema('日').optional(),
  hourGanZhi: ganzhiPairSchema('时').optional()
}).strict().superRefine((v, ctx) => {
  if (!v.yearGanZhi && !v.monthBranch && !v.monthGanZhi && !v.dayGanZhi && !v.hourGanZhi) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '干支覆盖至少需提供年、月、日、时其中一项'
    });
  }
  if (v.monthBranch && v.monthGanZhi && v.monthGanZhi.slice(-1) !== v.monthBranch) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['monthBranch'],
      message: `月建 ${v.monthBranch} 与月干支 ${v.monthGanZhi} 的地支不一致`
    });
  }
});
export type GanzhiOverride = z.infer<typeof GanzhiOverrideSchema>;

/**
 * Canonical proxy-divination subject roles matching liuyao.mjs.
 */
export const SubjectRoleSchema = z.enum([
  'self',
  'parent',
  'spouse_wife',
  'spouse_husband',
  'child',
  'sibling',
  'other'
]);
export type SubjectRole = z.infer<typeof SubjectRoleSchema>;

/**
 * Illness duration classification for Liuyao health readings matching liuyao.mjs.
 */
export const IllnessDurationSchema = z.enum(['acute', 'chronic']);
export type IllnessDuration = z.infer<typeof IllnessDurationSchema>;

const LIUYAO_ZHOUYI_METHODS = new Set<string>(['coins', 'dayan', 'manual']);
const MEIHUA_METHODS = new Set<string>(['time', 'numbers', 'text', 'manual']);

/**
 * Request payload to cast a new divination reading.
 */
export const CreateReadingRequestSchema = z.object({
  mode: DivinationModeSchema.optional(),
  method: CastingMethodSchema.optional(),
  question: z.string().trim().max(1000).default(''),
  category: CategoryIdSchema.optional(),
  customCategoryName: z.string().trim().max(24).optional(),
  customPrimaryYongshen: CustomYongshenSchema.optional(),
  lines: z.tuple([
    LineValueSchema,
    LineValueSchema,
    LineValueSchema,
    LineValueSchema,
    LineValueSchema,
    LineValueSchema
  ]).optional(),
  numbers: z.array(z.number().int().min(1).max(999999)).min(1).max(3).optional(),
  text: z.string().trim().min(1).max(64).optional(),
  seed: z.union([z.string().trim().min(1).max(128), z.number().int()]).optional(),
  datetime: IsoDateTimeSchema.optional(),
  longitude: z.number().min(-180).max(180).optional(),
  utcOffsetMinutes: z.number().int().min(-720).max(840).optional(),
  useTrueSolarTime: z.boolean().optional(),
  dayBoundary: DayBoundarySchema.optional(),
  ganzhiOverride: GanzhiOverrideSchema.optional(),
  subjectRole: SubjectRoleSchema.optional(),
  illnessDuration: IllnessDurationSchema.optional(),
  externalOmen: z.string().trim().max(500).optional(),
  strategyVersionId: z.number().int().positive().optional(),
  save: z.boolean().default(true)
}).superRefine((val, ctx) => {
  if (val.method === 'manual' && !val.lines) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['lines'],
      message: '手动起卦必须提供自初爻至上爻共 6 爻数值（6/7/8/9）'
    });
  }
  if (val.method === 'numbers' && !val.numbers) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['numbers'],
      message: '报数起卦必须提供 1~3 个整数'
    });
  }
  if (val.method === 'text' && !val.text) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['text'],
      message: '字占起卦必须提供非空汉字文本'
    });
  }
  if (val.mode && val.method) {
    const valid = val.mode === 'meihua'
      ? MEIHUA_METHODS.has(val.method)
      : LIUYAO_ZHOUYI_METHODS.has(val.method);
    if (!valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['method'],
        message: `流派 ${val.mode} 不支持起卦方式 ${val.method}`
      });
    }
  }
});
export type CreateReadingRequest = z.infer<typeof CreateReadingRequestSchema>;

/**
 * Sorting order for reading ledger queries.
 */
export const ReadingSortSchema = z.enum([
  'created_desc',
  'created_asc',
  'updated_desc',
  'verified_desc'
]);
export type ReadingSort = z.infer<typeof ReadingSortSchema>;

/**
 * Follow-up / AI-conversation / verification attention filter for reading queries.
 */
export const ReadingFollowUpFilterSchema = z.enum([
  'all',
  'with_ai',
  'with_followup',
  'without_ai',
  'needs_verification'
]);
export type ReadingFollowUpFilter = z.infer<typeof ReadingFollowUpFilterSchema>;

/**
 * Query parameters for listing readings with filtering, sorting, and pagination.
 */
const OptionalBooleanQuerySchema = z.preprocess(
  (v) => (v === '' || v === undefined ? undefined : v === true || v === 'true' || v === '1' ? true : v === false || v === 'false' || v === '0' ? false : v),
  z.boolean().optional()
);

export const ListReadingsQuerySchema = z.object({
  mode: DivinationModeSchema.optional(),
  category: CategoryIdSchema.optional(),
  outcome: VerificationOutcomeSchema.optional(),
  search: z.string().trim().max(200).optional(),
  followUp: ReadingFollowUpFilterSchema.optional(),
  starred: OptionalBooleanQuerySchema,
  tag: z.string().trim().max(32).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueRemindOnly: OptionalBooleanQuerySchema,
  sort: ReadingSortSchema.default('created_desc'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});
export type ListReadingsQuery = z.infer<typeof ListReadingsQuerySchema>;

/**
 * Paginated response payload for reading lists.
 */
export const ListReadingsResponseSchema = z.object({
  items: z.array(ReadingRecordSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(200),
  offset: z.number().int().nonnegative()
});
export type ListReadingsResponse = z.infer<typeof ListReadingsResponseSchema>;

/**
 * Full detail response for a single reading, including chart JSON, verification, and AI thread.
 */
export const ReadingDetailSchema = z.object({
  reading: ReadingRecordSchema,
  chart: z.record(z.unknown()),
  verification: VerificationRecordSchema.nullable(),
  interpretations: z.array(AiInterpretationRecordSchema),
  strategyVersion: z.record(z.unknown()).nullable().optional()
});
export type ReadingDetail = z.infer<typeof ReadingDetailSchema>;

/**
 * Accuracy aggregation bucket shared across mode, category, and strategy analytics.
 */
export const AnalyticsBucketSchema = z.object({
  total: z.number().int().nonnegative(),
  verified: z.number().int().nonnegative(),
  accurate: z.number().int().nonnegative(),
  partial: z.number().int().nonnegative(),
  inaccurate: z.number().int().nonnegative(),
  accuracyRate: z.number().min(0).max(1),
  averageScore: z.number().min(1).max(5).nullable()
});
export type AnalyticsBucket = z.infer<typeof AnalyticsBucketSchema>;

/**
 * Aggregated verification analytics matching aggregateVerificationRows().
 */
export const VerificationAnalyticsSchema = z.object({
  totalReadings: z.number().int().nonnegative(),
  verifiedCount: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
  accuracyRate: z.number().min(0).max(1),
  strictAccuracyRate: z.number().min(0).max(1),
  averageScore: z.number().min(1).max(5).nullable(),
  outcomeDistribution: z.object({
    accurate: z.number().int().nonnegative(),
    partial: z.number().int().nonnegative(),
    inaccurate: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative()
  }),
  timingDistribution: z.object({
    early: z.number().int().nonnegative(),
    exact: z.number().int().nonnegative(),
    late: z.number().int().nonnegative(),
    missed: z.number().int().nonnegative(),
    na: z.number().int().nonnegative()
  }),
  byMode: z.array(AnalyticsBucketSchema.extend({ mode: DivinationModeSchema })),
  byCategory: z.array(AnalyticsBucketSchema.extend({
    categoryId: CategoryIdSchema,
    categoryName: z.string(),
    byMode: z.record(DivinationModeSchema, AnalyticsBucketSchema)
  })),
  byStrategyVersion: z.array(AnalyticsBucketSchema.extend({
    strategyVersionId: z.number().int().positive().nullable(),
    version: z.number().int().positive().nullable(),
    name: z.string()
  })),
  feedbackTagCounts: z.array(z.object({
    tag: z.string(),
    count: z.number().int().nonnegative()
  })),
  suggestOptimize: z.boolean()
});
export type VerificationAnalytics = z.infer<typeof VerificationAnalyticsSchema>;
