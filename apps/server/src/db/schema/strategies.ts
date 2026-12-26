import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const strategyProfiles = sqliteTable(
  'strategy_profiles',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ownerId: text('owner_id').notNull().default('local'),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    isActive: integer('is_active').notNull().default(0),
    parentVersionId: integer('parent_version_id'),
    configJson: text('config_json').notNull(),
    changeSummary: text('change_summary').notNull().default(''),
    rationale: text('rationale').notNull().default(''),
    evidenceChartIdsJson: text('evidence_chart_ids_json').notNull().default('[]'),
    createdBy: text('created_by').notNull().default('system'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at'),
    syncSeq: integer('sync_seq').notNull().default(0)
  },
  (t) => [
    uniqueIndex('idx_strategy_owner_ver_unique').on(t.ownerId, t.version),
    index('idx_strategy_owner_seq').on(t.ownerId, t.syncSeq)
  ]
);

export const strategyDeployments = sqliteTable('strategy_deployments', {
  revision: integer('revision').primaryKey({ autoIncrement: true }),
  ownerId: text('owner_id').notNull().unique(),
  strategyId: integer('strategy_id')
    .notNull()
    .references(() => strategyProfiles.id, { onDelete: 'cascade' })
});

export const receivedStrategyDeployments = sqliteTable('received_strategy_deployments', {
  ownerId: text('owner_id').primaryKey(),
  revision: integer('revision').notNull()
});

export const optimizationRuns = sqliteTable(
  'optimization_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ownerId: text('owner_id').notNull().default('local'),
    triggerType: text('trigger_type').notNull().default('manual'),
    analyzerMode: text('analyzer_mode').notNull().default('statistical'),
    scopeType: text('scope_type').notNull().default('self'),
    targetScope: text('target_scope'),
    selectedUserIdsJson: text('selected_user_ids_json'),
    selectedChartIdsJson: text('selected_chart_ids_json'),
    sampleCount: integer('sample_count').notNull().default(0),
    metricsJson: text('metrics_json').notNull().default('{}'),
    diagnosisMarkdown: text('diagnosis_markdown').notNull().default(''),
    proposedConfigJson: text('proposed_config_json').notNull().default('{}'),
    diffJson: text('diff_json').notNull().default('[]'),
    rationale: text('rationale').notNull().default(''),
    evidenceChartIdsJson: text('evidence_chart_ids_json').notNull().default('[]'),
    appliedStrategyId: integer('applied_strategy_id'),
    status: text('status').notNull().default('proposed'),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at')
  },
  (t) => [
    index('idx_opt_runs_owner').on(t.ownerId, t.id),
    index('idx_opt_runs_scope').on(t.scopeType, t.id),
    index('idx_opt_runs_scope_status').on(t.scopeType, t.status, t.id)
  ]
);
