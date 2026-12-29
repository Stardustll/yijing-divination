import { foreignKey, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const readings = sqliteTable(
  'readings',
  {
    chartId: text('chart_id').notNull(),
    ownerId: text('owner_id').notNull().default('local'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at'),
    deletedAt: text('deleted_at'),
    syncSeq: integer('sync_seq').notNull().default(0),
    mode: text('mode').notNull(),
    method: text('method').notNull(),
    question: text('question').notNull().default(''),
    categoryId: text('category_id').notNull().default('general'),
    categoryName: text('category_name').notNull().default('综合占问'),
    benName: text('ben_name').notNull().default(''),
    bianName: text('bian_name').notNull().default(''),
    chartJson: text('chart_json').notNull(),
    ruleSummary: text('rule_summary').notNull().default(''),
    strategyVersionId: integer('strategy_version_id'),
    contentHash: text('content_hash')
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.chartId] }),
    index('idx_readings_owner_created').on(t.ownerId, t.createdAt),
    index('idx_readings_owner_seq').on(t.ownerId, t.syncSeq),
    index('idx_readings_mode_cat').on(t.mode, t.categoryId)
  ]
);

export const verifications = sqliteTable(
  'verifications',
  {
    chartId: text('chart_id').notNull(),
    ownerId: text('owner_id').notNull().default('local'),
    outcome: text('outcome').notNull().default('pending'),
    accuracyScore: integer('accuracy_score'),
    timingMatch: text('timing_match').notNull().default('na'),
    actualEvent: text('actual_event').notNull().default(''),
    feedbackTagsJson: text('feedback_tags_json').notNull().default('[]'),
    userNotes: text('user_notes').notNull().default(''),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
    syncSeq: integer('sync_seq').notNull().default(0)
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.chartId] }),
    foreignKey({
      columns: [t.ownerId, t.chartId],
      foreignColumns: [readings.ownerId, readings.chartId]
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    index('idx_verifications_owner_seq').on(t.ownerId, t.syncSeq)
  ]
);

export const aiInterpretations = sqliteTable(
  'ai_interpretations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ownerId: text('owner_id').notNull().default('local'),
    clientUid: text('client_uid'),
    chartId: text('chart_id').notNull(),
    role: text('role').notNull(),
    content: text('content').notNull(),
    providerName: text('provider_name').notNull().default(''),
    model: text('model').notNull().default(''),
    strategyVersionId: integer('strategy_version_id'),
    promptSnapshot: text('prompt_snapshot'),
    usageJson: text('usage_json'),
    createdAt: text('created_at').notNull(),
    syncSeq: integer('sync_seq').notNull().default(0)
  },
  (t) => [
    foreignKey({
      columns: [t.ownerId, t.chartId],
      foreignColumns: [readings.ownerId, readings.chartId]
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    index('idx_ai_interp_chart').on(t.chartId, t.id),
    index('idx_ai_interp_owner_uid').on(t.ownerId, t.clientUid),
    index('idx_ai_interp_owner_seq').on(t.ownerId, t.syncSeq)
  ]
);

export const clearedReadings = sqliteTable(
  'cleared_readings',
  {
    ownerId: text('owner_id').notNull(),
    chartId: text('chart_id').notNull(),
    clearedAt: text('cleared_at').notNull(),
    syncSeq: integer('sync_seq').notNull().default(0)
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.chartId] })]
);
