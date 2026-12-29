import type {
  AccessCodeRecord,
  AccessCodeSessionRecord,
  AccessCodeVerifyRequest,
  AdminAiProbeRequest,
  AdminAiProbeResponse,
  AdminBatchUserActionRequest,
  AdminCohortAnalyticsQuery,
  AdminCohortAnalyticsResponse,
  AdminCreateAccessCodesRequest,
  AdminCreateAnnouncementRequest,
  AdminCreateInvitationsRequest,
  AdminCreateUserRequest,
  AdminListAccessCodesQuery,
  AdminListAnnouncementsQuery,
  AdminListAuditLogsQuery,
  AdminListInvitationsQuery,
  AdminListOptimizationsQuery,
  AdminListReviewsQuery,
  AdminListUsersQuery,
  AdminManagedAiConfigRecord,
  AdminManagedAiStats,
  AdminManagedAiUpsertRequest,
  AdminManagedAiUsageQuery,
  AdminOverviewStats,
  AdminReconciliationStats,
  AdminRestoreBackupRequest,
  AdminReviewDecisionRequest,
  AdminSanitizedBackupExport,
  AdminStrategyApplyProposalRequest,
  AdminStrategyDeploymentSummary,
  AdminStrategyManualRequest,
  AdminStrategyOptimizeRequest,
  AdminUpdateAccessCodeRequest,
  AdminUpdateAiPolicyRequest,
  AdminUpdateAnnouncementRequest,
  AdminUpdateAuthPolicyRequest,
  AdminUpdateInvitationRequest,
  AdminUpdateUserRequest,
  AdminUserSummary,
  AiConfigRecord,
  AiConfigUpsertRequest,
  AiConnectionTestResult,
  AiInterpretationRecord,
  AiPolicy,
  AiProvider,
  AiSseEvent,
  AiStatus,
  AiUsageLogRecord,
  AnnouncementRecord,
  ArchiveScope,
  AuditLogRecord,
  AuthPolicy,
  CloudSyncTargetConfig,
  FollowUpRequest,
  InterpretRequest,
  InvitationRecord,
  ListReadingsQuery,
  ListReadingsResponse,
  LoginRequest,
  OptimizationRunRecord,
  ReadingDetail,
  ReadingRecord,
  RegisterRequest,
  RunOptimizationRequest,
  SessionRecord,
  StrategyProfileRecord,
  SyncConflictResolutionItem,
  SyncPreflightResponse,
  SyncPushPullResponse,
  SystemHealthStatus,
  SystemReadyStatus,
  UpdateProfileRequest,
  UpdateReadingMetaRequest,
  UpdateStrategyRequest,
  UpsertVerificationRequest,
  UserRecord,
  VerificationAnalytics,
  VerificationRecord,
  YijingArchiveEncryptedV2,
  YijingArchivePlainV2
} from '@yijing/contracts';
import type { ChartResult } from '@yijing/core';

/** 运行宿主平台标识。 */
export type HostPlatform = 'web' | 'desktop' | 'mobile';

/** 桌面端无边框标题栏窗口控制能力（Web/Mobile 省略）。 */
export interface HostWindowControls {
  minimize: () => void | Promise<void>;
  toggleMaximize: () => void | Promise<void>;
  close: () => void | Promise<void>;
  isMaximized?: () => boolean | Promise<boolean>;
  togglePin?: () => boolean | Promise<boolean>;
}

/** 宿主鉴权与站点策略快照。 */
export interface HostAuthState {
  connected: boolean;
  serverUrl: string | null;
  policy: AuthPolicy | null;
  user: UserRecord | null;
  accessSession: AccessCodeSessionRecord | null;
  announcements?: AnnouncementRecord[];
}

/** 本地与当前上下文数据持久化接口（Web 为 IndexedDB，Desktop/Mobile 为本地 SQLite）。 */
export interface HostLocalStorage {
  listReadings: (query?: Partial<ListReadingsQuery>) => Promise<ListReadingsResponse>;
  getReadingDetail: (chartId: string) => Promise<ReadingDetail | null>;
  saveReading: (chart: ChartResult) => Promise<ReadingRecord>;
  updateReadingMeta: (chartId: string, patch: UpdateReadingMetaRequest) => Promise<ReadingRecord>;
  deleteReading: (chartId: string) => Promise<void>;

  upsertVerification: (chartId: string, input: UpsertVerificationRequest) => Promise<VerificationRecord>;
  appendInterpretation: (
    record: Omit<AiInterpretationRecord, 'id'>
  ) => Promise<AiInterpretationRecord>;
  getAnalytics: () => Promise<VerificationAnalytics>;

  listStrategies: () => Promise<StrategyProfileRecord[]>;
  getActiveStrategy: () => Promise<StrategyProfileRecord>;
  saveStrategy: (input: UpdateStrategyRequest) => Promise<StrategyProfileRecord>;
  activateStrategy: (strategyId: number) => Promise<StrategyProfileRecord>;
  listOptimizations: () => Promise<OptimizationRunRecord[]>;
  runOptimization: (input: RunOptimizationRequest) => Promise<OptimizationRunRecord>;
  applyOptimization: (
    runId: number
  ) => Promise<{ run: OptimizationRunRecord; strategy: StrategyProfileRecord }>;
  rejectOptimization: (runId: number) => Promise<OptimizationRunRecord>;

  listAiConfigs: () => Promise<AiConfigRecord[]>;
  upsertAiConfig: (input: AiConfigUpsertRequest) => Promise<AiConfigRecord>;
  deleteAiConfig: (id: number) => Promise<void>;
  activateAiConfig: (id: number) => Promise<AiConfigRecord>;
  getAiStatus: () => Promise<AiStatus>;
}

/** 同步中心实时状态快照。 */
export interface HostSyncStatus {
  mode: 'offline' | 'server' | 'webdav' | 's3';
  state: 'idle' | 'syncing' | 'synced' | 'conflict' | 'error';
  serverUrl: string | null;
  lastSyncedAt: string | null;
  cursor: number;
  cloudTarget: CloudSyncTargetConfig | null;
  errorMessage?: string | null;
  autoSyncEnabled?: boolean;
}

/** 导入 `.yijing` 档案的汇总计数。 */
export interface ArchiveImportSummary {
  readings: number;
  verifications: number;
  interpretations: number;
  strategies: number;
  aiConfigs: number;
}

/** 多通道同步桥接接口（自建服务器 Sync v3 / WebDAV / S3 E2EE / `.yijing` 便携档案）。 */
export interface HostSyncBridge {
  getStatus: () => Promise<HostSyncStatus>;
  setServerUrl: (url: string | null) => Promise<HostSyncStatus>;
  setAutoSyncEnabled?: (enabled: boolean) => Promise<HostSyncStatus>;
  preflightServerSync: () => Promise<SyncPreflightResponse>;
  runServerSync: (decisions?: SyncConflictResolutionItem[]) => Promise<SyncPushPullResponse>;
  saveCloudTarget: (target: CloudSyncTargetConfig | null, passphrase?: string) => Promise<HostSyncStatus>;
  runCloudSync: (passphrase?: string) => Promise<{ ok: boolean; summary: string; syncedAt: string }>;
  exportArchive: (options?: {
    scope?: ArchiveScope;
    includeAiKeys?: boolean;
    passphrase?: string;
    chartIds?: string[];
  }) => Promise<YijingArchivePlainV2 | YijingArchiveEncryptedV2>;
  importArchive: (raw: unknown, passphrase?: string) => Promise<ArchiveImportSummary>;
}

/** 管理后台 5 大整合工作区服务端接口（仅在 admin 登录后由懒加载 AdminShell 调用）。 */
export interface HostAdminApi {
  getOverview: () => Promise<AdminOverviewStats>;

  // Workspace 1: Users & Access Governance
  listUsers: (query?: Partial<AdminListUsersQuery>) => Promise<{ items: AdminUserSummary[]; total: number }>;
  createUser: (req: AdminCreateUserRequest) => Promise<UserRecord>;
  updateUser: (userId: string, req: AdminUpdateUserRequest) => Promise<UserRecord>;
  batchUsers: (req: AdminBatchUserActionRequest) => Promise<{ affected: number }>;
  getAuthPolicy: () => Promise<AuthPolicy>;
  updateAuthPolicy: (req: AdminUpdateAuthPolicyRequest) => Promise<AuthPolicy>;
  listReviews: (query?: Partial<AdminListReviewsQuery>) => Promise<UserRecord[]>;
  approveReview: (userId: string, req: AdminReviewDecisionRequest) => Promise<UserRecord>;
  rejectReview: (userId: string, req: AdminReviewDecisionRequest) => Promise<UserRecord>;
  listInvitations: (query?: Partial<AdminListInvitationsQuery>) => Promise<InvitationRecord[]>;
  createInvitations: (req: AdminCreateInvitationsRequest) => Promise<InvitationRecord[]>;
  updateInvitation: (id: string, req: AdminUpdateInvitationRequest) => Promise<InvitationRecord>;
  listAccessCodes: (query?: Partial<AdminListAccessCodesQuery>) => Promise<AccessCodeRecord[]>;
  createAccessCodes: (req: AdminCreateAccessCodesRequest) => Promise<AccessCodeRecord[]>;
  updateAccessCode: (id: string, req: AdminUpdateAccessCodeRequest) => Promise<AccessCodeRecord>;
  listAccessCodeSessions: () => Promise<AccessCodeSessionRecord[]>;
  revokeAccessCodeSession: (sessionId: string) => Promise<void>;

  // Workspace 2: Managed AI Hub
  listManagedAiConfigs: () => Promise<AdminManagedAiConfigRecord[]>;
  upsertManagedAiConfig: (req: AdminManagedAiUpsertRequest) => Promise<AdminManagedAiConfigRecord>;
  deleteManagedAiConfig: (id: number) => Promise<void>;
  getAiPolicy: () => Promise<AiPolicy>;
  updateAiPolicy: (req: AdminUpdateAiPolicyRequest) => Promise<AiPolicy>;
  probeManagedAi: (req: AdminAiProbeRequest) => Promise<AdminAiProbeResponse>;
  getManagedAiStats: () => Promise<AdminManagedAiStats>;
  listManagedAiUsage: (
    query?: Partial<AdminManagedAiUsageQuery>
  ) => Promise<{ items: AiUsageLogRecord[]; total: number }>;

  // Workspace 3: Strategy & Cohort Optimization
  getCohortAnalytics: (query?: Partial<AdminCohortAnalyticsQuery>) => Promise<AdminCohortAnalyticsResponse>;
  listCohortOptimizations: (
    query?: Partial<AdminListOptimizationsQuery>
  ) => Promise<{ items: OptimizationRunRecord[]; total: number }>;
  createManualStrategy: (
    req: AdminStrategyManualRequest
  ) => Promise<{ run: OptimizationRunRecord; deployment: AdminStrategyDeploymentSummary | null }>;
  runCohortOptimization: (
    req: AdminStrategyOptimizeRequest
  ) => Promise<{ run: OptimizationRunRecord; deployment: AdminStrategyDeploymentSummary | null }>;
  applyCohortProposal: (
    runId: number,
    req: AdminStrategyApplyProposalRequest
  ) => Promise<AdminStrategyDeploymentSummary>;
  rollbackCohortProposal: (runId: number) => Promise<{ ok: boolean; restoredVersion: number }>;

  // Workspace 4: Announcements & Audit Logs
  listAnnouncements: (query?: Partial<AdminListAnnouncementsQuery>) => Promise<AnnouncementRecord[]>;
  createAnnouncement: (req: AdminCreateAnnouncementRequest) => Promise<AnnouncementRecord>;
  updateAnnouncement: (id: string, req: AdminUpdateAnnouncementRequest) => Promise<AnnouncementRecord>;
  deleteAnnouncement: (id: string) => Promise<void>;
  listAuditLogs: (
    query?: Partial<AdminListAuditLogsQuery>
  ) => Promise<{ items: AuditLogRecord[]; total: number }>;

  // Workspace 5: System & Data Governance
  getHealth: () => Promise<SystemHealthStatus>;
  getReady: () => Promise<SystemReadyStatus>;
  getReconciliation: () => Promise<AdminReconciliationStats>;
  exportSanitizedBackup: () => Promise<AdminSanitizedBackupExport>;
  restoreSanitizedBackup: (
    req: AdminRestoreBackupRequest
  ) => Promise<{ ok: boolean; dryRun: boolean; summary: string }>;
}

/** AI 模型列表拉取结果（支持远端 `/models` 发现或预设回退）。 */
export interface AiModelsFetchResult {
  ok: boolean;
  provider: AiProvider;
  models: string[];
  source: 'remote' | 'preset';
  error?: string;
}

/** 服务端接口与 AI SSE 流式通道。 */
export interface HostApiClient {
  isOnline: () => boolean;
  getServerUrl: () => string | null;
  getAuthState: () => Promise<HostAuthState>;
  verifyInviteCode: (code: string) => Promise<{ valid: boolean; message?: string; role?: string }>;
  login: (req: LoginRequest) => Promise<HostAuthState>;
  register: (
    req: RegisterRequest
  ) => Promise<HostAuthState & { pendingApproval?: boolean; message?: string }>;
  redeemAccessCode: (req: AccessCodeVerifyRequest) => Promise<HostAuthState>;
  logout: () => Promise<HostAuthState>;
  updateProfile: (req: UpdateProfileRequest) => Promise<UserRecord>;
  listSessions: () => Promise<SessionRecord[]>;
  revokeSession: (sessionId: string) => Promise<void>;

  streamInterpret: (
    req: InterpretRequest,
    onEvent: (event: AiSseEvent) => void,
    signal?: AbortSignal
  ) => Promise<void>;
  streamFollowUp: (
    req: FollowUpRequest,
    onEvent: (event: AiSseEvent) => void,
    signal?: AbortSignal
  ) => Promise<void>;
  testAiConnection: (
    config: Partial<AiConfigUpsertRequest> & { id?: number }
  ) => Promise<AiConnectionTestResult>;
  fetchAiModels: (
    config: Partial<AiConfigUpsertRequest> & { id?: number }
  ) => Promise<AiModelsFetchResult>;

  admin?: HostAdminApi;
}

/**
 * 跨平台统一应用宿主适配器接口：Web / Desktop (Tauri 2) / Mobile (Capacitor 7)
 * 通过注入不同实现的 `AppHostAdapter` 挂载完全一致的 `<YijingApp host={...} />`。
 */
export interface AppHostAdapter {
  readonly platform: HostPlatform;
  readonly appVersion: string;
  readonly storage: HostLocalStorage;
  readonly apiClient: HostApiClient;
  readonly syncBridge: HostSyncBridge;
  readonly windowControls?: HostWindowControls;
  readonly openExternalUrl?: (url: string) => Promise<void>;
  readonly openDataDir?: () => Promise<void>;
  readonly exportFile?: (filename: string, content: string, mimeType: string) => Promise<boolean>;
  readonly importFile?: (accept: string) => Promise<{ filename: string; content: string } | null>;
}
