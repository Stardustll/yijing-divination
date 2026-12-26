import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const aiConfigs = sqliteTable(
  'ai_configs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ownerId: text('owner_id').notNull().default('local'),
    name: text('name').notNull(),
    provider: text('provider').notNull(),
    baseUrl: text('base_url').notNull().default(''),
    apiKey: text('api_key').notNull().default(''),
    model: text('model').notNull().default(''),
    temperature: real('temperature'),
    maxTokens: integer('max_tokens').notNull().default(8192),
    contextWindow: integer('context_window').notNull().default(1048576),
    maxOutputTokens: integer('max_output_tokens').notNull().default(8192),
    reasoningEffort: text('reasoning_effort').notNull().default('auto'),
    isActive: integer('is_active').notNull().default(0),
    enabled: integer('enabled').notNull().default(1),
    distributionScope: text('distribution_scope').notNull().default('all_users'),
    targetUserIdsJson: text('target_user_ids_json').notNull().default('[]'),
    description: text('description').notNull().default(''),
    lastTestedAt: text('last_tested_at'),
    lastTestOk: integer('last_test_ok'),
    lastTestLatencyMs: integer('last_test_latency_ms'),
    lastTestError: text('last_test_error').notNull().default(''),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
    syncSeq: integer('sync_seq').notNull().default(0)
  },
  (t) => [
    uniqueIndex('idx_ai_configs_owner_name').on(t.ownerId, t.name),
    index('idx_ai_configs_owner').on(t.ownerId, t.isActive),
    index('idx_ai_configs_owner_seq').on(t.ownerId, t.syncSeq)
  ]
);

export const userAiPreferences = sqliteTable('user_ai_preferences', {
  ownerId: text('owner_id').primaryKey(),
  preferredManagedConfigId: integer('preferred_managed_config_id'),
  updatedAt: text('updated_at').notNull()
});

export const aiUsageLogs = sqliteTable(
  'ai_usage_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: text('user_id').notNull(),
    configId: integer('config_id'),
    configName: text('config_name').notNull().default(''),
    isManaged: integer('is_managed').notNull().default(0),
    action: text('action').notNull().default('interpret'),
    provider: text('provider').notNull().default(''),
    model: text('model').notNull().default(''),
    status: text('status').notNull().default('ok'),
    latencyMs: integer('latency_ms').notNull().default(0),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    totalTokens: integer('total_tokens'),
    errorMessage: text('error_message').notNull().default(''),
    createdAt: text('created_at').notNull()
  },
  (t) => [
    index('idx_ai_usage_user_managed').on(t.userId, t.isManaged, t.status, t.createdAt),
    index('idx_ai_usage_created').on(t.createdAt),
    index('idx_ai_usage_config').on(t.configId, t.createdAt)
  ]
);
