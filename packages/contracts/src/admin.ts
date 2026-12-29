import { z } from 'zod';
import {
  CategoryIdSchema,
  DivinationModeSchema,
  IsoDateTimeSchema,
  isSafeEndpointUrl
} from './common.js';
import {
  AiInterpretationRecordSchema,
  ReadingRecordSchema,
  VerificationAnalyticsSchema,
  VerificationOutcomeSchema,
  VerificationRecordSchema
} from './readings.js';
import {
  AiConfigRecordSchema,
  AiConfigUpsertRequestSchema,
  AiPolicySchema,
  AiProviderSchema,
  AiUsageActionSchema,
  AiUsageStatusSchema
} from './ai.js';
import {
  OptimizationAnalyzerModeSchema,
  OptimizationRunRecordSchema,
  OptimizationStatusSchema,
  OptimizationTargetScopeSchema,
  StrategyConfigPatchSchema,
  StrategyConfigSchema,
  StrategyDeploymentRecordSchema,
  StrategyProfileRecordSchema
} from './strategies.js';
import {
  AccessCodeEffectiveStatusSchema,
  AccessCodeRecordSchema,
  AccessCodeStatusSchema,
  AuthPolicySchema,
  EmailSchema,
  InvitationEffectiveStatusSchema,
  InvitationRecordSchema,
  InvitationStatusSchema,
  PasswordSchema,
  UserRecordSchema,
  UserRoleSchema,
  UserStatusSchema,
  UsernameSchema
} from './auth.js';

/**
 * Five consolidated v2.0 Admin Workspaces (zero CLI or Agent Skill installer routes).
 */
export const AdminWorkspaceIdSchema = z.enum([
  'users_access',
  'managed_ai',
  'strategy_cohort',
  'announcements_audit',
  'system_data'
]);
export type AdminWorkspaceId = z.infer<typeof AdminWorkspaceIdSchema>;

/* ============================================================================
 * Workspace 1: Users & Access Governance
 * ============================================================================ */

/**
 * Supported batch operations on selected user accounts.
 */
export const AdminBatchUserActionSchema = z.enum([
  'approve',
  'reject',
  'enable',
  'disable',
  'set_role',
  'revoke_sessions'
]);
export type AdminBatchUserAction = z.infer<typeof AdminBatchUserActionSchema>;

/**
 * Sort keys for the admin users directory.
 */
export const AdminUserSortSchema = z.enum([
  'role_created',
  'created_at_desc',
  'created_at_asc',
  'last_login_desc',
  'last_login_asc',
  'readings_desc',
  'readings_asc',
  'login_count_desc',
  'username_asc',
  'username_desc'
]);
export type AdminUserSort = z.infer<typeof AdminUserSortSchema>;

/**
 * Query parameters for listing users in Workspace 1.
 */
export const AdminListUsersQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  role: UserRoleSchema.optional(),
  status: UserStatusSchema.optional(),
  sortBy: AdminUserSortSchema.default('role_created'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});
export type AdminListUsersQuery = z.infer<typeof AdminListUsersQuerySchema>;

/**
 * Enriched user row returned in the admin directory.
 */
export const AdminUserSummarySchema = UserRecordSchema.extend({
  readingsCount: z.number().int().nonnegative(),
  verifiedCount: z.number().int().nonnegative(),
  activeSessionsCount: z.number().int().nonnegative(),
  aiAccessMode: z.enum(['personal', 'managed_targeted', 'managed_global', 'none']),
  aiEffectiveLabel: z.string().max(160)
});
export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>;

/**
 * Admin request to provision a new user directly.
 */
export const AdminCreateUserRequestSchema = z.object({
  username: UsernameSchema,
  email: EmailSchema.nullable().optional(),
  displayName: z.string().trim().min(1).max(64).optional(),
  password: PasswordSchema,
  role: UserRoleSchema.default('user'),
  status: UserStatusSchema.default('active'),
  bio: z.string().trim().max(500).default('')
});
export type AdminCreateUserRequest = z.infer<typeof AdminCreateUserRequestSchema>;

/**
 * Admin request to update a user's attributes, role, status, or reset password.
 */
export const AdminUpdateUserRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  email: EmailSchema.nullable().optional(),
  bio: z.string().trim().max(500).optional(),
  role: UserRoleSchema.optional(),
  status: UserStatusSchema.optional(),
  resetPassword: PasswordSchema.optional(),
  unlockLogin: z.boolean().optional(),
  reviewNote: z.string().trim().max(500).optional()
});
export type AdminUpdateUserRequest = z.infer<typeof AdminUpdateUserRequestSchema>;

/**
 * Admin batch governance action on multiple users.
 */
export const AdminBatchUserActionRequestSchema = z.object({
  userIds: z.array(z.string().trim().min(1).max(128)).min(1).max(200),
  action: AdminBatchUserActionSchema,
  role: UserRoleSchema.optional(),
  reviewNote: z.string().trim().max(500).optional()
}).superRefine((val, ctx) => {
  if (val.action === 'set_role' && !val.role) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['role'],
      message: '批量修改角色时必须指定目标 role'
    });
  }
});
export type AdminBatchUserActionRequest = z.infer<typeof AdminBatchUserActionRequestSchema>;

/**
 * Admin request to update registration, invitation, and site-access gate policy.
 */
export const AdminUpdateAuthPolicyRequestSchema = AuthPolicySchema.partial();
export type AdminUpdateAuthPolicyRequest = z.infer<typeof AdminUpdateAuthPolicyRequestSchema>;

/**
 * Query parameters for listing pending/reviewed registration requests.
 */
export const AdminListReviewsQuerySchema = z.object({
  status: z.enum(['pending', 'rejected', 'active', 'all']).default('pending'),
  search: z.string().trim().max(200).optional()
});
export type AdminListReviewsQuery = z.infer<typeof AdminListReviewsQuerySchema>;

/**
 * Admin decision payload when approving or rejecting a registration application.
 */
export const AdminReviewDecisionRequestSchema = z.object({
  role: UserRoleSchema.optional(),
  reviewNote: z.string().trim().max(500).default('')
});
export type AdminReviewDecisionRequest = z.infer<typeof AdminReviewDecisionRequestSchema>;

/**
 * Query parameters for listing invitations in Workspace 1.
 */
export const AdminListInvitationsQuerySchema = z.object({
  status: z.union([InvitationEffectiveStatusSchema, z.literal('all')]).optional(),
  search: z.string().trim().max(200).optional(),
  createdBy: z.string().trim().max(128).optional()
});
export type AdminListInvitationsQuery = z.infer<typeof AdminListInvitationsQuerySchema>;

/**
 * Admin request to batch-generate invitation codes (1-20 at a time).
 */
export const AdminCreateInvitationsRequestSchema = z.object({
  count: z.number().int().min(1).max(20).default(1),
  prefix: z.string().trim().regex(/^[A-Za-z0-9]{1,12}$/).default('YJ'),
  role: UserRoleSchema.default('user'),
  autoApprove: z.boolean().default(true),
  maxUses: z.number().int().min(0).max(10000).default(1),
  expiresInDays: z.number().min(0).max(3650).nullable().optional(),
  boundEmail: EmailSchema.nullable().optional(),
  note: z.string().trim().max(200).default('')
});
export type AdminCreateInvitationsRequest = z.infer<typeof AdminCreateInvitationsRequestSchema>;

/**
 * Admin request to update or revoke an invitation code.
 */
export const AdminUpdateInvitationRequestSchema = z.object({
  status: InvitationStatusSchema.optional(),
  role: UserRoleSchema.optional(),
  autoApprove: z.boolean().optional(),
  maxUses: z.number().int().min(0).max(10000).optional(),
  expiresInDays: z.number().min(0).max(3650).nullable().optional(),
  boundEmail: EmailSchema.nullable().optional(),
  note: z.string().trim().max(200).optional()
});
export type AdminUpdateInvitationRequest = z.infer<typeof AdminUpdateInvitationRequestSchema>;

/**
 * Query parameters for listing site access codes.
 */
export const AdminListAccessCodesQuerySchema = z.object({
  status: z.union([AccessCodeEffectiveStatusSchema, z.literal('all')]).optional(),
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0)
});
export type AdminListAccessCodesQuery = z.infer<typeof AdminListAccessCodesQuerySchema>;

/**
 * Admin request to generate site access codes (1-20 at a time).
 */
export const AdminCreateAccessCodesRequestSchema = z.object({
  count: z.number().int().min(1).max(20).default(1),
  prefix: z.string().trim().regex(/^[A-Za-z0-9]{1,12}$/).default('AK'),
  maxUses: z.number().int().min(0).max(10000).default(1),
  expiresInDays: z.number().min(0).max(3650).nullable().optional(),
  sessionHours: z.number().int().min(1).max(720).optional(),
  note: z.string().trim().max(200).default('')
});
export type AdminCreateAccessCodesRequest = z.infer<typeof AdminCreateAccessCodesRequestSchema>;

/**
 * Admin request to update or revoke a site access code.
 */
export const AdminUpdateAccessCodeRequestSchema = z.object({
  status: AccessCodeStatusSchema.optional(),
  maxUses: z.number().int().min(0).max(10000).optional(),
  expiresInDays: z.number().min(0).max(3650).nullable().optional(),
  sessionHours: z.number().int().min(1).max(720).optional(),
  note: z.string().trim().max(200).optional()
});
export type AdminUpdateAccessCodeRequest = z.infer<typeof AdminUpdateAccessCodeRequestSchema>;

/* ============================================================================
 * Workspace 2: Managed AI Hub
 * ============================================================================ */

/**
 * Admin-managed AI channel record with target user badges and usage counters.
 */
export const AdminManagedAiConfigRecordSchema = AiConfigRecordSchema.extend({
  targetUsers: z.array(z.object({
    id: z.string().min(1).max(128),
    username: z.string().min(1).max(32),
    displayName: z.string().max(64)
  })).default([]),
  usageToday: z.number().int().nonnegative().default(0),
  usage7d: z.number().int().nonnegative().default(0)
});
export type AdminManagedAiConfigRecord = z.infer<typeof AdminManagedAiConfigRecordSchema>;

/**
 * Admin request to create or update a global/managed AI channel.
 */
export const AdminManagedAiUpsertRequestSchema = AiConfigUpsertRequestSchema;
export type AdminManagedAiUpsertRequest = z.infer<typeof AdminManagedAiUpsertRequestSchema>;

/**
 * Admin request to update site-wide managed AI policy.
 */
export const AdminUpdateAiPolicyRequestSchema = AiPolicySchema.partial();
export type AdminUpdateAiPolicyRequest = z.infer<typeof AdminUpdateAiPolicyRequestSchema>;

/**
 * Admin connectivity test probe request (supports saved config id or unsaved draft fields).
 */
export const AdminAiProbeRequestSchema = z.object({
  id: z.number().int().positive().optional(),
  provider: AiProviderSchema.optional(),
  baseUrl: z.string().trim().max(512).optional(),
  apiKey: z.string().trim().max(512).optional(),
  model: z.string().trim().max(160).optional()
}).superRefine((val, ctx) => {
  if (val.baseUrl && val.provider !== 'local-rule' && !isSafeEndpointUrl(val.baseUrl)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['baseUrl'],
      message: '探测地址必须为合法的 HTTP/HTTPS URL 且不能包含凭据或云元数据地址'
    });
  }
});
export type AdminAiProbeRequest = z.infer<typeof AdminAiProbeRequestSchema>;

/**
 * Admin connectivity test probe result (errors always secret-sanitized).
 */
export const AdminAiProbeResponseSchema = z.object({
  ok: z.boolean(),
  provider: z.string().max(64),
  model: z.string().max(160),
  latencyMs: z.number().int().nonnegative(),
  error: z.string().max(500).optional(),
  testedAt: IsoDateTimeSchema.optional()
});
export type AdminAiProbeResponse = z.infer<typeof AdminAiProbeResponseSchema>;

/**
 * Aggregated managed AI pool health, coverage, and 7-day usage metrics.
 */
export const AdminManagedAiStatsSchema = z.object({
  totalManagedConfigs: z.number().int().nonnegative(),
  enabledManagedConfigs: z.number().int().nonnegative(),
  healthyManagedConfigs: z.number().int().nonnegative(),
  activeUsersTotal: z.number().int().nonnegative(),
  coveredByManagedUsers: z.number().int().nonnegative(),
  usingPersonalAiUsers: z.number().int().nonnegative(),
  uncoveredUsers: z.number().int().nonnegative(),
  callsToday: z.number().int().nonnegative(),
  calls7d: z.number().int().nonnegative(),
  activeUsersToday: z.number().int().nonnegative(),
  errorRate7d: z.number().min(0).max(1),
  avgLatencyMs7d: z.number().int().nonnegative()
});
export type AdminManagedAiStats = z.infer<typeof AdminManagedAiStatsSchema>;

/**
 * Query parameters for inspecting AI usage logs in Workspace 2.
 */
export const AdminManagedAiUsageQuerySchema = z.object({
  configId: z.coerce.number().int().positive().optional(),
  userId: z.string().trim().max(128).optional(),
  action: AiUsageActionSchema.optional(),
  status: AiUsageStatusSchema.optional(),
  since: IsoDateTimeSchema.optional(),
  until: IsoDateTimeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});
export type AdminManagedAiUsageQuery = z.infer<typeof AdminManagedAiUsageQuerySchema>;

/* ============================================================================
 * Workspace 3: Strategy & Cohort Optimization
 * ============================================================================ */

/**
 * Query parameters for cohort verification analytics across selected users/charts.
 */
export const AdminCohortAnalyticsQuerySchema = z.object({
  userIds: z.array(z.string().trim().min(1).max(128)).max(500).optional(),
  chartIds: z.array(z.string().trim().min(1).max(64)).max(500).optional(),
  mode: DivinationModeSchema.optional(),
  category: CategoryIdSchema.optional(),
  onlyVerified: z.boolean().default(false)
});
export type AdminCohortAnalyticsQuery = z.infer<typeof AdminCohortAnalyticsQuerySchema>;

/**
 * Cohort analytics response paired with the current global default strategy.
 */
export const AdminCohortAnalyticsResponseSchema = VerificationAnalyticsSchema.extend({
  distinctUserIds: z.array(z.string().min(1).max(128)),
  globalStrategy: StrategyProfileRecordSchema
});
export type AdminCohortAnalyticsResponse = z.infer<typeof AdminCohortAnalyticsResponseSchema>;

/**
 * Admin request to create (and optionally deploy) a manual strategy decision.
 */
export const AdminStrategyManualRequestSchema = z.object({
  targetScope: OptimizationTargetScopeSchema.default('global_default'),
  userIds: z.array(z.string().trim().min(1).max(128)).max(500).optional(),
  patch: StrategyConfigPatchSchema.optional(),
  config: StrategyConfigSchema.optional(),
  name: z.string().trim().max(120).default(''),
  changeSummary: z.string().trim().max(500).default(''),
  rationale: z.string().trim().max(4000).default(''),
  apply: z.boolean().default(false)
}).superRefine((val, ctx) => {
  if (!val.patch && !val.config) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['patch'], message: '必须提供 patch 或 config' });
  }
  if (val.targetScope === 'selected_users' && (!val.userIds || val.userIds.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['userIds'],
      message: '定向用户范围必须至少选择 1 位用户'
    });
  }
});
export type AdminStrategyManualRequest = z.infer<typeof AdminStrategyManualRequestSchema>;

/**
 * Admin request to run a cohort-based strategy optimization job.
 */
export const AdminStrategyOptimizeRequestSchema = z.object({
  userIds: z.array(z.string().trim().min(1).max(128)).max(500).optional(),
  chartIds: z.array(z.string().trim().min(1).max(64)).max(500).optional(),
  targetScope: OptimizationTargetScopeSchema.default('global_default'),
  apply: z.boolean().default(false),
  preferAi: z.boolean().default(true),
  focusNote: z.string().trim().max(500).default(''),
  aiConfigId: z.number().int().positive().optional()
}).superRefine((val, ctx) => {
  if (val.targetScope === 'selected_users' && (!val.userIds || val.userIds.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['userIds'],
      message: '定向用户范围必须至少选择 1 位用户'
    });
  }
});
export type AdminStrategyOptimizeRequest = z.infer<typeof AdminStrategyOptimizeRequestSchema>;

/**
 * Admin request to apply an existing optimization proposal to a target cohort.
 */
export const AdminStrategyApplyProposalRequestSchema = z.object({
  targetScope: OptimizationTargetScopeSchema.optional(),
  userIds: z.array(z.string().trim().min(1).max(128)).max(500).optional()
}).superRefine((val, ctx) => {
  if (val.targetScope === 'selected_users' && (!val.userIds || val.userIds.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['userIds'],
      message: '定向下发时必须至少指定 1 位目标用户'
    });
  }
});
export type AdminStrategyApplyProposalRequest = z.infer<typeof AdminStrategyApplyProposalRequestSchema>;

/**
 * Query parameters for listing admin cohort optimization runs.
 */
export const AdminListOptimizationsQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  status: OptimizationStatusSchema.optional(),
  targetScope: OptimizationTargetScopeSchema.optional(),
  analyzerMode: OptimizationAnalyzerModeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});
export type AdminListOptimizationsQuery = z.infer<typeof AdminListOptimizationsQuerySchema>;

/**
 * Deployment receipt summary produced after applying a cohort strategy proposal.
 */
export const AdminStrategyDeploymentSummarySchema = z.object({
  targetScope: OptimizationTargetScopeSchema,
  affectedUserCount: z.number().int().nonnegative(),
  affectedUserIds: z.array(z.string().min(1).max(128)),
  globalStrategy: StrategyProfileRecordSchema.nullable(),
  deployments: z.array(StrategyDeploymentRecordSchema).default([])
});
export type AdminStrategyDeploymentSummary = z.infer<typeof AdminStrategyDeploymentSummarySchema>;

/* ============================================================================
 * Workspace 4: Announcements & Audit Logs
 * ============================================================================ */

/**
 * Announcement visual severity level.
 */
export const AnnouncementLevelSchema = z.enum(['info', 'success', 'warning', 'danger']);
export type AnnouncementLevel = z.infer<typeof AnnouncementLevelSchema>;

/**
 * Announcement target audience visibility.
 */
export const AnnouncementAudienceSchema = z.enum(['all', 'authenticated', 'users']);
export type AnnouncementAudience = z.infer<typeof AnnouncementAudienceSchema>;

/**
 * Computed effective lifecycle status of an announcement.
 */
export const AnnouncementEffectiveStatusSchema = z.enum([
  'active',
  'scheduled',
  'expired',
  'disabled'
]);
export type AnnouncementEffectiveStatus = z.infer<typeof AnnouncementEffectiveStatusSchema>;

/**
 * System announcement record matching formatAnnouncementRow().
 */
export const AnnouncementRecordSchema = z.object({
  id: z.string().min(1).max(128),
  title: z.string().max(120),
  content: z.string().min(1).max(600),
  level: AnnouncementLevelSchema,
  audience: AnnouncementAudienceSchema,
  dismissible: z.boolean(),
  pinned: z.boolean(),
  enabled: z.boolean(),
  effectiveStatus: AnnouncementEffectiveStatusSchema,
  startsAt: IsoDateTimeSchema.nullable(),
  expiresAt: IsoDateTimeSchema.nullable(),
  createdBy: z.string().min(1).max(128).nullable(),
  createdByName: z.string().max(64),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema
});
export type AnnouncementRecord = z.infer<typeof AnnouncementRecordSchema>;

/**
 * Admin request to create a system announcement (enforces expiresAt > startsAt).
 */
export const AdminCreateAnnouncementRequestSchema = z.object({
  title: z.string().trim().max(120).default(''),
  content: z.string().trim().min(1).max(600),
  level: AnnouncementLevelSchema.default('info'),
  audience: AnnouncementAudienceSchema.default('all'),
  dismissible: z.boolean().default(true),
  pinned: z.boolean().default(false),
  enabled: z.boolean().default(true),
  startsAt: IsoDateTimeSchema.nullable().optional(),
  expiresAt: IsoDateTimeSchema.nullable().optional()
}).superRefine((val, ctx) => {
  if (val.startsAt && val.expiresAt && Date.parse(val.expiresAt) <= Date.parse(val.startsAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['expiresAt'],
      message: '公告过期时间必须晚于生效时间'
    });
  }
});
export type AdminCreateAnnouncementRequest = z.infer<typeof AdminCreateAnnouncementRequestSchema>;

/**
 * Admin request to update an existing system announcement.
 */
export const AdminUpdateAnnouncementRequestSchema = z.object({
  title: z.string().trim().max(120).optional(),
  content: z.string().trim().min(1).max(600).optional(),
  level: AnnouncementLevelSchema.optional(),
  audience: AnnouncementAudienceSchema.optional(),
  dismissible: z.boolean().optional(),
  pinned: z.boolean().optional(),
  enabled: z.boolean().optional(),
  startsAt: IsoDateTimeSchema.nullable().optional(),
  expiresAt: IsoDateTimeSchema.nullable().optional()
}).superRefine((val, ctx) => {
  if (val.startsAt && val.expiresAt && Date.parse(val.expiresAt) <= Date.parse(val.startsAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['expiresAt'],
      message: '公告过期时间必须晚于生效时间'
    });
  }
});
export type AdminUpdateAnnouncementRequest = z.infer<typeof AdminUpdateAnnouncementRequestSchema>;

/**
 * Query parameters for listing announcements in Workspace 4.
 */
export const AdminListAnnouncementsQuerySchema = z.object({
  status: z.union([AnnouncementEffectiveStatusSchema, z.literal('all')]).default('all'),
  search: z.string().trim().max(200).optional()
});
export type AdminListAnnouncementsQuery = z.infer<typeof AdminListAnnouncementsQuerySchema>;

/**
 * Audit log outcome status.
 */
export const AuditLogStatusSchema = z.enum(['ok', 'failed']);
export type AuditLogStatus = z.infer<typeof AuditLogStatusSchema>;

/**
 * Security audit log record with correlation requestId.
 */
export const AuditLogRecordSchema = z.object({
  id: z.number().int().positive(),
  actorId: z.string().max(128).nullable(),
  actorUsername: z.string().max(64).nullable(),
  action: z.string().min(1).max(120),
  targetType: z.string().max(64).nullable(),
  targetId: z.string().max(256).nullable(),
  ip: z.string().max(64).nullable(),
  requestId: z.string().max(64).nullable(),
  status: AuditLogStatusSchema,
  detail: z.record(z.unknown()).nullable(),
  createdAt: IsoDateTimeSchema
});
export type AuditLogRecord = z.infer<typeof AuditLogRecordSchema>;

/**
 * Filterable query parameters for security audit logs (including requestId trace lookup).
 */
export const AdminListAuditLogsQuerySchema = z.object({
  action: z.string().trim().max(120).optional(),
  actor: z.string().trim().max(128).optional(),
  status: AuditLogStatusSchema.optional(),
  requestId: z.string().trim().max(64).optional(),
  search: z.string().trim().max(200).optional(),
  since: IsoDateTimeSchema.optional(),
  until: IsoDateTimeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(80),
  offset: z.coerce.number().int().min(0).default(0)
});
export type AdminListAuditLogsQuery = z.infer<typeof AdminListAuditLogsQuerySchema>;

/* ============================================================================
 * Workspace 5: System & Data Governance
 * ============================================================================ */

/**
 * Server runtime deployment modes (web-server, desktop sidecar, local-app, cloud-server).
 */
export const SystemRuntimeModeSchema = z.enum([
  'web-server',
  'desktop',
  'local-app',
  'cloud-server'
]);
export type SystemRuntimeMode = z.infer<typeof SystemRuntimeModeSchema>;

/**
 * Runtime health and vault status payload returned by GET /api/health and Workspace 5.
 */
export const SystemHealthStatusSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['healthy', 'degraded']),
  service: z.literal('yijing-divination'),
  version: z.string().min(1).max(32),
  protocolVersion: z.number().int().positive(),
  runtimeMode: SystemRuntimeModeSchema,
  uptimeSec: z.number().int().nonnegative(),
  serverTime: IsoDateTimeSchema,
  db: z.object({
    ok: z.boolean(),
    encryptedVault: z.boolean()
  }),
  vault: z.object({
    active: z.boolean(),
    source: z.string().max(64)
  }),
  activeStrategyVersion: z.number().int().positive()
});
export type SystemHealthStatus = z.infer<typeof SystemHealthStatusSchema>;

/**
 * Readiness probe response verifying database and classical hexagram corpus availability.
 */
export const SystemReadyStatusSchema = z.object({
  ok: z.boolean(),
  ready: z.boolean(),
  checks: z.object({
    database: z.boolean(),
    corpus: z.boolean()
  })
});
export type SystemReadyStatus = z.infer<typeof SystemReadyStatusSchema>;

/**
 * Admin dashboard overview statistics matching getAdminOverview().
 */
export const AdminOverviewStatsSchema = z.object({
  totalUsers: z.number().int().nonnegative(),
  activeUsersCount: z.number().int().nonnegative(),
  disabledUsersCount: z.number().int().nonnegative(),
  pendingUsersCount: z.number().int().nonnegative(),
  rejectedUsersCount: z.number().int().nonnegative(),
  adminCount: z.number().int().nonnegative(),
  activeSessionsCount: z.number().int().nonnegative(),
  activeInvitesCount: z.number().int().nonnegative(),
  totalInviteUsages: z.number().int().nonnegative(),
  accessCodesActiveCount: z.number().int().nonnegative(),
  settings: AuthPolicySchema,
  aiPolicy: AiPolicySchema,
  managedAi: z.object({
    totalConfigs: z.number().int().nonnegative(),
    enabledConfigs: z.number().int().nonnegative(),
    defaultConfigName: z.string(),
    defaultModel: z.string(),
    coveredUsers: z.number().int().nonnegative(),
    activeUsersTotal: z.number().int().nonnegative(),
    callsToday: z.number().int().nonnegative(),
    calls7d: z.number().int().nonnegative()
  }),
  activeAnnouncementsCount: z.number().int().nonnegative(),
  vaultActive: z.boolean(),
  totalReadings: z.number().int().nonnegative(),
  verifiedReadings: z.number().int().nonnegative(),
  globalAccuracyRate: z.number().min(0).max(1),
  averageScore: z.number().min(1).max(5).nullable(),
  activeGlobalStrategy: StrategyProfileRecordSchema,
  recentOptimizationsCount: z.number().int().nonnegative()
});
export type AdminOverviewStats = z.infer<typeof AdminOverviewStatsSchema>;

/**
 * Query parameters for cross-tenant readings governance in Workspace 5.
 */
export const AdminReadingsGovernanceQuerySchema = z.object({
  userIds: z.array(z.string().trim().min(1).max(128)).max(200).optional(),
  chartIds: z.array(z.string().trim().min(1).max(64)).max(200).optional(),
  mode: DivinationModeSchema.optional(),
  category: CategoryIdSchema.optional(),
  outcome: VerificationOutcomeSchema.optional(),
  onlyVerified: z.boolean().default(false),
  includeGuests: z.boolean().default(false),
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});
export type AdminReadingsGovernanceQuery = z.infer<typeof AdminReadingsGovernanceQuerySchema>;

/**
 * Batch delete readings request for Workspace 5 data governance.
 */
export const AdminBatchDeleteReadingsRequestSchema = z.object({
  items: z.array(z.object({
    chartId: z.string().trim().min(1).max(64),
    ownerId: z.string().trim().min(1).max(128).optional()
  })).max(500).optional(),
  chartIds: z.array(z.string().trim().min(1).max(64)).max(500).optional()
}).refine(
  (val) => Boolean((val.items && val.items.length > 0) || (val.chartIds && val.chartIds.length > 0)),
  { message: '请至少提供 1 条待删除的卦录编号' }
);
export type AdminBatchDeleteReadingsRequest = z.infer<typeof AdminBatchDeleteReadingsRequestSchema>;

/**
 * Storage integrity and sync-cursor reconciliation report for Workspace 5.
 */
export const AdminReconciliationStatsSchema = z.object({
  totalUsers: z.number().int().nonnegative(),
  totalReadings: z.number().int().nonnegative(),
  softDeletedReadings: z.number().int().nonnegative(),
  orphanedVerifications: z.number().int().nonnegative(),
  orphanedInterpretations: z.number().int().nonnegative(),
  activeGuestSessions: z.number().int().nonnegative(),
  expiredSessions: z.number().int().nonnegative(),
  syncCursorHead: z.number().int().nonnegative(),
  checkedAt: IsoDateTimeSchema
});
export type AdminReconciliationStats = z.infer<typeof AdminReconciliationStatsSchema>;

/**
 * Sanitized full-site admin backup export (zero password hashes, zero raw session tokens,
 * zero user private AI configs, and masked secrets on managed AI configs).
 */
export const AdminSanitizedBackupExportSchema = z.object({
  format: z.literal('yijing-admin-backup'),
  schemaVersion: z.literal(2),
  sanitized: z.literal(true),
  exportedAt: IsoDateTimeSchema,
  overview: AdminOverviewStatsSchema,
  settings: AuthPolicySchema,
  aiPolicy: AiPolicySchema,
  announcements: z.array(AnnouncementRecordSchema),
  users: z.array(UserRecordSchema),
  invitations: z.array(InvitationRecordSchema),
  accessCodes: z.array(AccessCodeRecordSchema),
  readings: z.array(ReadingRecordSchema),
  verifications: z.array(VerificationRecordSchema),
  interpretations: z.array(AiInterpretationRecordSchema),
  strategies: z.array(StrategyProfileRecordSchema),
  optimizationRuns: z.array(OptimizationRunRecordSchema),
  managedAiConfigs: z.array(AiConfigRecordSchema),
  recentAuditLogs: z.array(AuditLogRecordSchema)
});
export type AdminSanitizedBackupExport = z.infer<typeof AdminSanitizedBackupExportSchema>;

/**
 * Explicit-confirmation request to restore a sanitized v2 admin backup.
 */
export const AdminRestoreBackupRequestSchema = z.object({
  confirm: z.literal('RESTORE_CONFIRMED'),
  mode: z.enum(['merge', 'replace']).default('merge'),
  dryRun: z.boolean().default(false),
  backup: AdminSanitizedBackupExportSchema
});
export type AdminRestoreBackupRequest = z.infer<typeof AdminRestoreBackupRequestSchema>;

/**
 * Explicit-confirmation request to migrate/import legacy v1.4.3 SQLite DB or JSON backups.
 */
export const AdminLegacyV1ImportRequestSchema = z.object({
  confirm: z.literal('IMPORT_LEGACY_V1_CONFIRMED'),
  sourceType: z.enum(['sqlite_v1_4_3', 'admin_json_v1', 'account_json_v1']),
  sourcePath: z.string().trim().min(1).max(1024).optional(),
  payload: z.record(z.unknown()).optional(),
  sourceMasterKey: z.string().min(1).max(1024).optional(),
  targetOwnerId: z.string().trim().min(1).max(128).optional(),
  dryRun: z.boolean().default(false)
}).superRefine((val, ctx) => {
  if (val.sourceType === 'sqlite_v1_4_3' && !val.sourcePath) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['sourcePath'],
      message: '导入 v1.4.3 SQLite 数据库必须指定 sourcePath'
    });
  }
  if (val.sourceType !== 'sqlite_v1_4_3' && !val.payload) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['payload'],
      message: '导入旧版 JSON 备份必须提供 payload'
    });
  }
});
export type AdminLegacyV1ImportRequest = z.infer<typeof AdminLegacyV1ImportRequestSchema>;
