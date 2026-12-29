import { describe, expect, it } from 'vitest';
import * as contracts from '../src/index.js';
import {
  AccessCodeRecordSchema,
  AccessCodeSessionRecordSchema,
  AccessCodeVerifyRequestSchema,
  AdminAiProbeRequestSchema,
  AdminBatchUserActionRequestSchema,
  AdminCreateAccessCodesRequestSchema,
  AdminCreateAnnouncementRequestSchema,
  AdminCreateInvitationsRequestSchema,
  AdminLegacyV1ImportRequestSchema,
  AdminListAuditLogsQuerySchema,
  AdminManagedAiConfigRecordSchema,
  AdminManagedAiStatsSchema,
  AdminReconciliationStatsSchema,
  AdminRestoreBackupRequestSchema,
  AdminSanitizedBackupExportSchema,
  AdminStrategyManualRequestSchema,
  AdminWorkspaceIdSchema,
  AiConfigRecordSchema,
  AiConfigUpsertRequestSchema,
  AiInterpretationRecordSchema,
  AiPolicySchema,
  AiSseEventSchema,
  AiUsageLogRecordSchema,
  AuditLogRecordSchema,
  AuthPolicySchema,
  AvatarUrlSchema,
  CloudDeltaPayloadSchema,
  CloudSyncManifestSchema,
  CloudSyncTargetConfigSchema,
  CreateReadingRequestSchema,
  DEFAULT_STRATEGY_CONFIG,
  EncryptedBlobEnvelopeSchema,
  FollowUpRequestSchema,
  GanzhiOverrideSchema,
  IllnessDurationSchema,
  InterpretRequestSchema,
  InvitationRecordSchema,
  KdfParamsSchema,
  ListReadingsQuerySchema,
  LoginRequestSchema,
  MAX_AVATAR_URL_BYTES,
  OptimizationRunRecordSchema,
  PasswordSchema,
  ReadingRecordSchema,
  RegisterRequestSchema,
  RegistrationModeSchema,
  SYNC_PROTOCOL_VERSION,
  SessionRecordSchema,
  StrategyConfigSchema,
  StrategyDeploymentRecordSchema,
  StrategyProfileRecordSchema,
  SubjectRoleSchema,
  SyncConflictDecisionSchema,
  SyncPreflightResponseSchema,
  SyncPushPullRequestSchema,
  SyncPushPullResponseSchema,
  SystemHealthStatusSchema,
  UpdateProfileRequestSchema,
  UpsertVerificationRequestSchema,
  UserRecordSchema,
  UsernameSchema,
  VerificationRecordSchema,
  YijingArchiveEnvelopeSchema,
  detectArchiveEnvelopeKind
} from '../src/index.js';

const NOW_ISO = '2026-12-25T12:00:00.000Z';
const LATER_ISO = '2026-12-26T12:00:00.000Z';
const SHA256_SAMPLE = 'a'.repeat(64);
const BASE64_16_BYTES = 'AAAAAAAAAAAAAAAAAAAAAA=='; // 16 bytes
const BASE64_12_BYTES = 'AAAAAAAAAAAAAAAA'; // 12 bytes
const BASE64_17_BYTES = 'AAAAAAAAAAAAAAAAAAAAAAA='; // 17 bytes
const BASE64_8_BYTES = 'AAAAAAAAAAA='; // 8 bytes

function buildSampleStrategyProfile() {
  return {
    id: 1,
    version: 1,
    name: '正统基线策略 v1',
    isActive: true,
    parentVersionId: null,
    config: DEFAULT_STRATEGY_CONFIG,
    changeSummary: '初始基线',
    rationale: '严格遵循古法口径',
    evidenceChartIds: ['YJ-20261225-A1B2C3'],
    createdBy: 'system',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO
  };
}

function buildSampleUser() {
  return {
    id: 'usr_0123456789abcdef',
    username: 'qimen_tester',
    email: 'tester@example.com',
    displayName: '易学研习者',
    role: 'user' as const,
    status: 'active' as const,
    bio: '专注京房纳甲与梅花易数复盘',
    avatarUrl: 'preset:taiji',
    invitedBy: null,
    inviterName: null,
    inviteCode: null,
    registerNote: '',
    reviewedBy: null,
    reviewerName: null,
    reviewedAt: null,
    reviewNote: '',
    lastLoginAt: NOW_ISO,
    loginCount: 3,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO
  };
}

function buildSampleAuthPolicy() {
  return {
    registrationMode: 'invite_or_approval' as const,
    allowUserInvite: true,
    userInviteQuota: 5,
    userInviteAutoApprove: true,
    requireEmailOnRegister: false,
    requireReasonOnApproval: true,
    requireLoginToAccess: false,
    allowAccessCode: true,
    accessCodeSessionHours: 24
  };
}

function buildSampleAiConfig() {
  return {
    id: 7,
    name: 'DeepSeek 主力通道',
    provider: 'deepseek' as const,
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-****9f2a',
    hasApiKey: true,
    encryptedAtRest: true,
    model: 'deepseek-flash',
    contextWindow: 1048576,
    reasoningEffort: 'auto' as const,
    isActive: true,
    enabled: true,
    distributionScope: 'all_users' as const,
    targetUserIds: [],
    description: '全员默认解卦服务',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO
  };
}

describe('Readings, Verifications & Interpretations contracts', () => {
  it('validates valid CreateReadingRequest payloads across all three schools', () => {
    const liuyaoManual = CreateReadingRequestSchema.parse({
      mode: 'liuyao',
      method: 'manual',
      question: '下月项目立项是否顺利？',
      category: 'career',
      lines: [7, 8, 9, 7, 6, 8],
      longitude: 116.4,
      useTrueSolarTime: true,
      dayBoundary: 'zi_23'
    });
    expect(liuyaoManual.save).toBe(true);
    expect(liuyaoManual.lines).toEqual([7, 8, 9, 7, 6, 8]);

    const meihuaNumbers = CreateReadingRequestSchema.parse({
      mode: 'meihua',
      method: 'numbers',
      numbers: [18, 27],
      externalOmen: '窗外喜鹊鸣叫'
    });
    expect(meihuaNumbers.numbers).toEqual([18, 27]);

    const zhouyiDayan = CreateReadingRequestSchema.parse({
      mode: 'zhouyi',
      method: 'dayan',
      seed: 'fixed-seed-2026'
    });
    expect(zhouyiDayan.method).toBe('dayan');

    // Classical case Ganzhi override + Liuyao proxy subjectRole & illnessDuration parity
    const classicalCase = CreateReadingRequestSchema.parse({
      mode: 'liuyao',
      method: 'manual',
      category: 'health',
      question: '代占父病',
      lines: [7, 8, 9, 7, 6, 8],
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' },
      subjectRole: 'parent',
      illnessDuration: 'acute'
    });
    expect(classicalCase.ganzhiOverride).toEqual({ monthBranch: '申', dayGanZhi: '戊午' });
    expect(classicalCase.subjectRole).toBe('parent');
    expect(classicalCase.illnessDuration).toBe('acute');

    expect(IllnessDurationSchema.options).toEqual(['acute', 'chronic']);
    expect(SubjectRoleSchema.options).toEqual([
      'self',
      'parent',
      'spouse_wife',
      'spouse_husband',
      'child',
      'sibling',
      'other'
    ]);
    expect(GanzhiOverrideSchema.safeParse({}).success).toBe(false);
    expect(GanzhiOverrideSchema.safeParse({ month: '甲申', day: '戊午' }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({
      mode: 'liuyao',
      category: 'health',
      illnessDuration: 'recent'
    }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({
      mode: 'liuyao',
      subjectRole: 'stranger'
    }).success).toBe(false);
  });

  it('rejects school/method mismatches and malformed manual lines', () => {
    expect(CreateReadingRequestSchema.safeParse({ mode: 'meihua', method: 'coins' }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({ mode: 'liuyao', method: 'time' }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({ mode: 'liuyao', method: 'manual' }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({
      mode: 'liuyao',
      method: 'manual',
      lines: [7, 8, 9, 7, 6]
    }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({
      mode: 'liuyao',
      method: 'manual',
      lines: [5, 7, 8, 9, 7, 8]
    }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({ mode: 'meihua', method: 'numbers' }).success).toBe(false);
  });

  it('coerces and bounds ListReadingsQuery parameters', () => {
    const query = ListReadingsQuerySchema.parse({
      mode: 'liuyao',
      category: 'wealth',
      outcome: 'accurate',
      search: '求财',
      followUp: 'with_followup',
      sort: 'verified_desc',
      limit: '25',
      offset: '10'
    });
    expect(query.limit).toBe(25);
    expect(query.offset).toBe(10);
    expect(query.followUp).toBe('with_followup');

    expect(ListReadingsQuerySchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(ListReadingsQuerySchema.safeParse({ offset: -1 }).success).toBe(false);
  });

  it('validates ReadingRecord, VerificationRecord, UpsertVerificationRequest, and AiInterpretationRecord', () => {
    const verReq = UpsertVerificationRequestSchema.parse({
      outcome: 'accurate',
      accuracyScore: 5,
      timingMatch: 'exact',
      actualEvent: '如期签约',
      feedbackTags: ['用神准确', '应期准确'],
      userNotes: '辰日应验'
    });
    expect(verReq.accuracyScore).toBe(5);
    expect(UpsertVerificationRequestSchema.safeParse({ outcome: 'accurate', accuracyScore: 6 }).success).toBe(false);
    expect(UpsertVerificationRequestSchema.safeParse({ outcome: 'accurate', accuracyScore: 0 }).success).toBe(false);

    const verification = VerificationRecordSchema.parse({
      chartId: 'YJ-20261225-A1B2C3',
      ...verReq,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO
    });
    expect(verification.outcome).toBe('accurate');

    const reading = ReadingRecordSchema.parse({
      chartId: 'YJ-20261225-A1B2C3',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      mode: 'liuyao',
      method: 'coins',
      question: '合作签约能否成行？',
      categoryId: 'cooperation',
      categoryName: '合作/人际',
      benName: '地天泰',
      bianName: '水天需',
      ruleSummary: '世应相生，财爻得月建帮扶',
      strategyVersionId: 1,
      interpretationCount: 2,
      hasAiInterpretation: true,
      verification
    });
    expect(reading.chartId).toBe('YJ-20261225-A1B2C3');

    const interp = AiInterpretationRecordSchema.parse({
      id: 101,
      clientUid: 'interp_abc123',
      chartId: 'YJ-20261225-A1B2C3',
      role: 'assistant',
      content: '此卦世爻持妻财旺相……',
      providerName: 'DeepSeek',
      model: 'deepseek-flash',
      strategyVersionId: 1,
      promptSnapshot: null,
      usage: { promptTokens: 1200, completionTokens: 640, totalTokens: 1840 },
      createdAt: NOW_ISO
    });
    expect(interp.usage?.totalTokens).toBe(1840);
  });
});

describe('AI configuration, policy, usage & SSE contracts', () => {
  it('enforces masked secrets on AiConfigRecord and safe URLs on AiConfigUpsertRequest', () => {
    expect(AiConfigRecordSchema.safeParse(buildSampleAiConfig()).success).toBe(true);
    expect(AiConfigRecordSchema.safeParse({ ...buildSampleAiConfig(), apiKey: '' }).success).toBe(true);
    expect(AiConfigRecordSchema.safeParse({ ...buildSampleAiConfig(), apiKey: 'enc****(vault)' }).success).toBe(true);
    // Must reject raw plaintext API key on read record
    expect(AiConfigRecordSchema.safeParse({
      ...buildSampleAiConfig(),
      apiKey: 'sk-live-secret-key-should-never-leak-123456'
    }).success).toBe(false);

    expect(AiConfigUpsertRequestSchema.safeParse({
      name: 'My OpenAI',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-plain-write-allowed-123456',
      model: 'gpt-5',
      contextWindow: 1048576,
      reasoningEffort: 'medium'
    }).success).toBe(true);

    // Reject SSRF metadata URL and embedded credentials
    expect(AiConfigUpsertRequestSchema.safeParse({
      name: 'Bad SSRF',
      provider: 'custom',
      baseUrl: 'http://169.254.169.254/latest/meta-data'
    }).success).toBe(false);
    expect(AiConfigUpsertRequestSchema.safeParse({
      name: 'Cred URL',
      provider: 'custom',
      baseUrl: 'https://user:pass@api.example.com/v1'
    }).success).toBe(false);
    // selected_users requires at least one target user
    expect(AiConfigUpsertRequestSchema.safeParse({
      name: 'Targeted',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      distributionScope: 'selected_users',
      targetUserIds: []
    }).success).toBe(false);
  });

  it('validates AiPolicy bounds, AiUsageLogRecord, InterpretRequest, FollowUpRequest, and all 5 AiSseEvent variants', () => {
    expect(AiPolicySchema.parse({ enabled: true, allowUserCustomAi: false, dailyLimitPerUser: 50 }).dailyLimitPerUser).toBe(50);
    expect(AiPolicySchema.safeParse({ enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 10001 }).success).toBe(false);
    expect(AiPolicySchema.safeParse({ enabled: true, allowUserCustomAi: true, dailyLimitPerUser: -1 }).success).toBe(false);

    expect(AiUsageLogRecordSchema.safeParse({
      id: 1,
      userId: 'usr_1',
      configId: 7,
      configName: 'DeepSeek 主力通道',
      isManaged: true,
      action: 'interpret',
      provider: 'deepseek',
      model: 'deepseek-flash',
      status: 'ok',
      latencyMs: 1420,
      promptTokens: 800,
      completionTokens: 450,
      totalTokens: 1250,
      errorMessage: '',
      createdAt: NOW_ISO
    }).success).toBe(true);

    expect(InterpretRequestSchema.safeParse({ chartId: 'YJ-20261225-A1B2C3', stream: true }).success).toBe(true);
    expect(InterpretRequestSchema.safeParse({ stream: true }).success).toBe(false);
    expect(FollowUpRequestSchema.safeParse({ chartId: 'YJ-20261225-A1B2C3', question: '应期能否细化到旬日？' }).success).toBe(true);

    const events = [
      {
        type: 'meta',
        chartId: 'YJ-20261225-A1B2C3',
        strategy: { id: 1, version: 1, name: '正统基线策略 v1' },
        isManaged: true,
        provider: 'deepseek',
        model: 'deepseek-flash',
        contextWindow: 1048576,
        reasoningEffort: 'high'
      },
      { type: 'reasoning', text: '先查月建日辰旺衰……' },
      { type: 'delta', text: '本卦地天泰，' },
      {
        type: 'done',
        chartId: 'YJ-20261225-A1B2C3',
        interpretation: '本卦地天泰，主客相得。',
        provider: 'deepseek',
        model: 'deepseek-flash',
        latencyMs: 2100,
        usedFallback: false,
        isManaged: true
      },
      { type: 'error', error: '上游服务超时', code: 'UPSTREAM_TIMEOUT', retryable: true }
    ];
    for (const evt of events) {
      expect(AiSseEventSchema.safeParse(evt).success).toBe(true);
    }
    expect(AiSseEventSchema.safeParse({ type: 'unknown', text: 'bad' }).success).toBe(false);

    const interpretationRecord = {
      id: 201,
      clientUid: 'interp_lead_1',
      chartId: 'YJ-20261225-A1B2C3',
      role: 'assistant',
      content: '本卦地天泰，主客相得。',
      providerName: 'DeepSeek',
      model: 'deepseek-flash',
      strategyVersionId: 3,
      strategyVersion: 2,
      promptSnapshot: null,
      usage: null,
      createdAt: NOW_ISO
    };
    const userInterpretationRecord = {
      id: 200,
      clientUid: 'interp_user_1',
      chartId: 'YJ-20261225-A1B2C3',
      role: 'user',
      content: '应期能否细化到旬日？',
      providerName: 'DeepSeek',
      model: 'deepseek-flash',
      strategyVersionId: 3,
      strategyVersion: 2,
      promptSnapshot: null,
      usage: null,
      createdAt: NOW_ISO
    };
    const parsedDone = AiSseEventSchema.parse({
      type: 'done',
      chartId: 'YJ-20261225-A1B2C3',
      interpretation: '本卦地天泰，主客相得。',
      interpretationRecord,
      userInterpretationRecord,
      provider: 'deepseek',
      model: 'deepseek-flash',
      latencyMs: 2100,
      usedFallback: false,
      isManaged: true
    });
    expect(parsedDone.type).toBe('done');
    if (parsedDone.type === 'done') {
      expect(parsedDone.interpretationRecord?.clientUid).toBe('interp_lead_1');
      expect(parsedDone.interpretationRecord?.strategyVersion).toBe(2);
      expect(parsedDone.userInterpretationRecord?.clientUid).toBe('interp_user_1');
      expect(parsedDone.userInterpretationRecord?.strategyVersion).toBe(2);
    }
    const parsedNullUser = AiSseEventSchema.parse({
      type: 'done',
      chartId: 'YJ-20261225-A1B2C3',
      interpretation: '本卦地天泰，主客相得。',
      userInterpretationRecord: null,
      provider: 'deepseek',
      model: 'deepseek-flash',
      latencyMs: 2100,
      usedFallback: false,
      isManaged: true
    });
    expect(parsedNullUser.type === 'done' ? parsedNullUser.userInterpretationRecord : 'unexpected').toBeNull();
  });
});

describe('Strategy & Optimization contracts', () => {
  it('enforces exact strategy bounds matching strategy-schema.mjs and guards immutable laws', () => {
    expect(StrategyConfigSchema.safeParse(DEFAULT_STRATEGY_CONFIG).success).toBe(true);

    // Exact boundary edges succeed
    const edgeValid = structuredClone(DEFAULT_STRATEGY_CONFIG);
    edgeValid.liuyaoWeights.monthWeight = 0.5;
    edgeValid.liuyaoWeights.dayWeight = 2.0;
    edgeValid.liuyaoWeights.movingLineWeight = 2.2;
    edgeValid.meihuaWeights.outcomeWeight = 2.5;
    edgeValid.meihuaWeights.processWeight = 0.5;
    edgeValid.aiReadingStyle.structureEmphasis = ['先断吉凶', '应期推演'];
    edgeValid.aiReadingStyle.customGuidelines = [
      { id: 'g-1', scope: 'liuyao', rule: '问求财遇兄弟发动优先提示防损耗', evidenceChartIds: ['YJ-1'] }
    ];
    expect(StrategyConfigSchema.safeParse(edgeValid).success).toBe(true);

    // Out-of-bounds weights fail
    const badMoving = structuredClone(DEFAULT_STRATEGY_CONFIG);
    badMoving.liuyaoWeights.movingLineWeight = 2.25;
    expect(StrategyConfigSchema.safeParse(badMoving).success).toBe(false);

    const badOutcome = structuredClone(DEFAULT_STRATEGY_CONFIG);
    badOutcome.meihuaWeights.outcomeWeight = 0.95;
    expect(StrategyConfigSchema.safeParse(badOutcome).success).toBe(false);

    // Immutable classical law violations fail
    const badGuideline = structuredClone(DEFAULT_STRATEGY_CONFIG);
    badGuideline.aiReadingStyle.customGuidelines = [
      { id: 'bad-1', scope: 'meihua', rule: '梅花解卦时混入六亲和六神综合判断', evidenceChartIds: [] }
    ];
    expect(StrategyConfigSchema.safeParse(badGuideline).success).toBe(false);

    // Unknown top-level section rejected by .strict()
    expect(StrategyConfigSchema.safeParse({ ...DEFAULT_STRATEGY_CONFIG, hack: true }).success).toBe(false);

    // categoryPreferredMode validates allowed categories and modes
    const validCatPref = structuredClone(DEFAULT_STRATEGY_CONFIG);
    validCatPref.castingStrategy.categoryPreferredMode = { wealth: 'liuyao', travel: 'meihua' };
    expect(StrategyConfigSchema.safeParse(validCatPref).success).toBe(true);

    const invalidCatPref = structuredClone(DEFAULT_STRATEGY_CONFIG);
    (invalidCatPref.castingStrategy.categoryPreferredMode as Record<string, unknown>).nonexistent_cat = 'liuyao';
    expect(StrategyConfigSchema.safeParse(invalidCatPref).success).toBe(false);

    // Array cap enforcement: structureEmphasis <= 8, customGuidelines <= 12
    const tooManyEmphasis = structuredClone(DEFAULT_STRATEGY_CONFIG);
    tooManyEmphasis.aiReadingStyle.structureEmphasis = Array.from({ length: 9 }, (_, i) => `重点${i + 1}`);
    expect(StrategyConfigSchema.safeParse(tooManyEmphasis).success).toBe(false);

    const tooManyGuidelines = structuredClone(DEFAULT_STRATEGY_CONFIG);
    tooManyGuidelines.aiReadingStyle.customGuidelines = Array.from({ length: 13 }, (_, i) => ({
      id: `g-${i + 1}`,
      scope: 'all' as const,
      rule: `经验准则 ${i + 1}`,
      evidenceChartIds: []
    }));
    expect(StrategyConfigSchema.safeParse(tooManyGuidelines).success).toBe(false);
  });

  it('validates StrategyProfileRecord, OptimizationRunRecord, and StrategyDeploymentRecord', () => {
    const profile = StrategyProfileRecordSchema.parse(buildSampleStrategyProfile());
    expect(profile.version).toBe(1);

    const run = OptimizationRunRecordSchema.parse({
      id: 12,
      ownerId: 'usr_admin',
      triggerType: 'manual',
      analyzerMode: 'ai',
      scopeType: 'admin_cohort',
      targetScope: 'selected_users',
      selectedUserIds: ['usr_1', 'usr_2'],
      selectedChartIds: ['YJ-20261225-A1B2C3'],
      sampleCount: 15,
      metrics: { accuracyRate: 0.78 },
      diagnosisMarkdown: '## 复盘诊断\n旬空惩罚权重偏低。',
      proposedConfig: DEFAULT_STRATEGY_CONFIG,
      diff: [{ path: 'liuyaoWeights.xunkongPenalty', label: '旬空警示权重', before: 1.0, after: 1.2 }],
      rationale: '近 15 例已验卦显示旬空提示不足',
      evidenceChartIds: ['YJ-20261225-A1B2C3'],
      appliedStrategyId: 1,
      status: 'applied',
      createdAt: NOW_ISO,
      resolvedAt: NOW_ISO
    });
    expect(run.scopeType).toBe('admin_cohort');

    const deployment = StrategyDeploymentRecordSchema.parse({
      revision: 4,
      ownerId: 'usr_1',
      strategy: profile
    });
    expect(deployment.revision).toBe(4);
  });
});

describe('Auth, RBAC, Sessions, Invitations & Access Codes contracts', () => {
  it('supports all 5 registration modes and enforces username/password/avatar security rules', () => {
    expect(RegistrationModeSchema.options).toEqual([
      'open',
      'approval',
      'invite_only',
      'invite_or_approval',
      'closed'
    ]);

    expect(UsernameSchema.safeParse('dao_master').success).toBe(true);
    expect(UsernameSchema.safeParse('a@b.com').success).toBe(false);
    expect(UsernameSchema.safeParse('local').success).toBe(false);
    expect(UsernameSchema.safeParse('__global_ai__').success).toBe(false);
    expect(UsernameSchema.safeParse('a').success).toBe(false);

    expect(PasswordSchema.safeParse('StrongPass2026').success).toBe(true);
    expect(PasswordSchema.safeParse('onlyletters').success).toBe(false);
    expect(PasswordSchema.safeParse('12345678').success).toBe(false);
    expect(PasswordSchema.safeParse('a1b2c3').success).toBe(false);

    expect(AvatarUrlSchema.safeParse('preset:cinnabar').success).toBe(true);
    expect(AvatarUrlSchema.safeParse('data:image/png;base64,iVBORw0KGgo=').success).toBe(true);
    expect(AvatarUrlSchema.safeParse('https://evil.example.com/tracker.png').success).toBe(false);
    expect(AvatarUrlSchema.safeParse('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').success).toBe(false);
    expect(AvatarUrlSchema.safeParse(`data:image/png;base64,${'A'.repeat(MAX_AVATAR_URL_BYTES + 10)}`).success).toBe(false);
  });

  it('prevents secret hash leaks on UserRecord, SessionRecord, and AccessCodeSessionRecord', () => {
    expect(UserRecordSchema.safeParse(buildSampleUser()).success).toBe(true);
    expect(UserRecordSchema.safeParse({ ...buildSampleUser(), passwordHash: 'scrypt$aa$bb' }).success).toBe(false);

    const session = {
      id: 'sess_abcdef1234',
      deviceLabel: 'Windows · Edge',
      ip: '127.0.0.1',
      userAgent: 'Mozilla/5.0',
      createdAt: NOW_ISO,
      lastSeenAt: NOW_ISO,
      expiresAt: LATER_ISO,
      isCurrent: true
    };
    expect(SessionRecordSchema.safeParse(session).success).toBe(true);
    expect(SessionRecordSchema.safeParse({ ...session, tokenHash: SHA256_SAMPLE }).success).toBe(false);

    const acSession = {
      id: 'acs_12345678',
      accessCodeId: 'ac_12345678',
      code: 'AK-7K9M2P3Q',
      note: '访客体验通行码',
      maxUses: 10,
      usedCount: 2,
      remainingUses: 8,
      sessionHours: 24,
      expiresAt: LATER_ISO,
      createdAt: NOW_ISO
    };
    expect(AccessCodeSessionRecordSchema.safeParse(acSession).success).toBe(true);
    expect(AccessCodeSessionRecordSchema.safeParse({ ...acSession, tokenHash: SHA256_SAMPLE }).success).toBe(false);
  });

  it('validates AuthPolicy, InvitationRecord, AccessCodeRecord, and Auth request DTOs', () => {
    expect(AuthPolicySchema.safeParse(buildSampleAuthPolicy()).success).toBe(true);
    expect(AuthPolicySchema.safeParse({ ...buildSampleAuthPolicy(), accessCodeSessionHours: 721 }).success).toBe(false);
    expect(AuthPolicySchema.safeParse({ ...buildSampleAuthPolicy(), userInviteQuota: 1001 }).success).toBe(false);

    expect(LoginRequestSchema.safeParse({ account: 'qimen_tester', password: 'StrongPass2026' }).success).toBe(true);
    expect(RegisterRequestSchema.safeParse({
      username: 'new_user',
      email: 'NEW@Example.com',
      password: 'StrongPass2026',
      inviteCode: 'YJ-A3B7K9M2'
    }).success).toBe(true);
    expect(AccessCodeVerifyRequestSchema.safeParse({ code: 'AK-7K9M2P3Q' }).success).toBe(true);

    expect(UpdateProfileRequestSchema.safeParse({ displayName: '新昵称', bio: '简注' }).success).toBe(true);
    expect(UpdateProfileRequestSchema.safeParse({ newPassword: 'NewPassword99' }).success).toBe(false);
    expect(UpdateProfileRequestSchema.safeParse({
      currentPassword: 'OldPassword88',
      newPassword: 'NewPassword99',
      revokeOtherSessions: true
    }).success).toBe(true);

    expect(InvitationRecordSchema.safeParse({
      id: 'inv_001',
      code: 'YJ-A3B7K9M2',
      createdBy: 'usr_admin',
      createdByName: '系统管理员',
      createdByRole: 'admin',
      role: 'user',
      autoApprove: true,
      maxUses: 5,
      usedCount: 1,
      remainingUses: 4,
      boundEmail: null,
      note: '内测批次',
      status: 'active',
      effectiveStatus: 'active',
      expiresAt: LATER_ISO,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      usages: [{ id: 1, userId: 'usr_1', username: 'u1', displayName: '用户一', usedAt: NOW_ISO }]
    }).success).toBe(true);

    expect(AccessCodeRecordSchema.safeParse({
      id: 'ac_001',
      code: 'AK-7K9M2P3Q',
      createdBy: 'usr_admin',
      createdByName: '系统管理员',
      maxUses: 10,
      usedCount: 1,
      remainingUses: 9,
      sessionHours: 24,
      note: '公开演示',
      status: 'active',
      effectiveStatus: 'active',
      expiresAt: LATER_ISO,
      lastUsedAt: NOW_ISO,
      activeSessionsCount: 1,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      usages: [{ id: 1, ip: '127.0.0.1', deviceLabel: 'Windows · Chrome', usedAt: NOW_ISO }]
    }).success).toBe(true);
  });
});

describe('5 Consolidated Admin Workspaces contracts', () => {
  it('defines exactly the 5 consolidated workspaces with zero CLI or skill routes', () => {
    expect(AdminWorkspaceIdSchema.options).toEqual([
      'users_access',
      'managed_ai',
      'strategy_cohort',
      'announcements_audit',
      'system_data'
    ]);
  });

  it('validates Workspace 1-4 requests and security constraints', () => {
    // Workspace 1: Users & Access
    expect(AdminBatchUserActionRequestSchema.safeParse({
      userIds: ['usr_1'],
      action: 'set_role'
    }).success).toBe(false);
    expect(AdminBatchUserActionRequestSchema.safeParse({
      userIds: ['usr_1'],
      action: 'set_role',
      role: 'admin'
    }).success).toBe(true);
    expect(AdminCreateInvitationsRequestSchema.safeParse({ count: 21 }).success).toBe(false);
    expect(AdminCreateAccessCodesRequestSchema.safeParse({ count: 5, sessionHours: 48 }).success).toBe(true);

    // Workspace 2: Managed AI Hub
    expect(AdminManagedAiConfigRecordSchema.safeParse({
      ...buildSampleAiConfig(),
      targetUsers: [{ id: 'usr_1', username: 'u1', displayName: '用户一' }],
      usageToday: 12,
      usage7d: 88
    }).success).toBe(true);
    expect(AdminAiProbeRequestSchema.safeParse({
      provider: 'custom',
      baseUrl: 'http://169.254.169.254/latest'
    }).success).toBe(false);
    expect(AdminManagedAiStatsSchema.safeParse({
      totalManagedConfigs: 2,
      enabledManagedConfigs: 2,
      healthyManagedConfigs: 2,
      activeUsersTotal: 10,
      coveredByManagedUsers: 8,
      usingPersonalAiUsers: 2,
      uncoveredUsers: 0,
      callsToday: 25,
      calls7d: 140,
      activeUsersToday: 6,
      errorRate7d: 0.02,
      avgLatencyMs7d: 1850
    }).success).toBe(true);

    // Workspace 3: Strategy & Cohort
    expect(AdminStrategyManualRequestSchema.safeParse({
      targetScope: 'selected_users',
      patch: { liuyaoWeights: { monthWeight: 1.2 } }
    }).success).toBe(false);
    expect(AdminStrategyManualRequestSchema.safeParse({
      targetScope: 'selected_users',
      userIds: ['usr_1'],
      patch: { liuyaoWeights: { monthWeight: 1.2 } },
      apply: true
    }).success).toBe(true);

    // Workspace 4: Announcements & Audit Logs
    expect(AdminCreateAnnouncementRequestSchema.safeParse({
      title: '维护通知',
      content: '今晚维护 10 分钟',
      startsAt: LATER_ISO,
      expiresAt: NOW_ISO
    }).success).toBe(false);
    expect(AdminCreateAnnouncementRequestSchema.safeParse({
      title: '维护通知',
      content: '今晚维护 10 分钟',
      startsAt: NOW_ISO,
      expiresAt: LATER_ISO
    }).success).toBe(true);

    const auditQuery = AdminListAuditLogsQuerySchema.parse({
      action: 'admin.user_update',
      requestId: 'req_20261225_001',
      limit: '100'
    });
    expect(auditQuery.requestId).toBe('req_20261225_001');
    expect(AuditLogRecordSchema.safeParse({
      id: 99,
      actorId: 'usr_admin',
      actorUsername: 'admin',
      action: 'admin.backup_export',
      targetType: 'backup',
      targetId: 'full-site',
      ip: '127.0.0.1',
      requestId: 'req_20261225_001',
      status: 'ok',
      detail: { sanitized: true },
      createdAt: NOW_ISO
    }).success).toBe(true);
  });

  it('validates Workspace 5 System Health, Reconciliation, Sanitized Backup & Explicit-Confirm Restore / Legacy v1 Import', () => {
    expect(SystemHealthStatusSchema.safeParse({
      ok: true,
      status: 'healthy',
      service: 'yijing-divination',
      version: '2.0.0',
      protocolVersion: SYNC_PROTOCOL_VERSION,
      runtimeMode: 'cloud-server',
      uptimeSec: 3600,
      serverTime: NOW_ISO,
      db: { ok: true, encryptedVault: true },
      vault: { active: true, source: 'keyring' },
      activeStrategyVersion: 1
    }).success).toBe(true);

    expect(AdminReconciliationStatsSchema.safeParse({
      totalUsers: 10,
      totalReadings: 120,
      softDeletedReadings: 3,
      orphanedVerifications: 0,
      orphanedInterpretations: 0,
      activeGuestSessions: 1,
      expiredSessions: 2,
      syncCursorHead: 405,
      checkedAt: NOW_ISO
    }).success).toBe(true);

    const sampleBackup = {
      format: 'yijing-admin-backup' as const,
      schemaVersion: 2 as const,
      sanitized: true as const,
      exportedAt: NOW_ISO,
      overview: {
        totalUsers: 1,
        activeUsersCount: 1,
        disabledUsersCount: 0,
        pendingUsersCount: 0,
        rejectedUsersCount: 0,
        adminCount: 1,
        activeSessionsCount: 1,
        activeInvitesCount: 0,
        totalInviteUsages: 0,
        accessCodesActiveCount: 0,
        settings: buildSampleAuthPolicy(),
        aiPolicy: { enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 0 },
        managedAi: {
          totalConfigs: 1,
          enabledConfigs: 1,
          defaultConfigName: 'DeepSeek 主力通道',
          defaultModel: 'deepseek-flash',
          coveredUsers: 1,
          activeUsersTotal: 1,
          callsToday: 0,
          calls7d: 0
        },
        activeAnnouncementsCount: 0,
        vaultActive: true,
        totalReadings: 0,
        verifiedReadings: 0,
        globalAccuracyRate: 0,
        averageScore: null,
        activeGlobalStrategy: buildSampleStrategyProfile(),
        recentOptimizationsCount: 0
      },
      settings: buildSampleAuthPolicy(),
      aiPolicy: { enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 0 },
      announcements: [],
      users: [buildSampleUser()],
      invitations: [],
      accessCodes: [],
      readings: [],
      verifications: [],
      interpretations: [],
      strategies: [buildSampleStrategyProfile()],
      optimizationRuns: [],
      managedAiConfigs: [buildSampleAiConfig()],
      recentAuditLogs: []
    };
    expect(AdminSanitizedBackupExportSchema.safeParse(sampleBackup).success).toBe(true);

    // Sanitized backup rejects leaked passwordHash or plaintext API key
    expect(AdminSanitizedBackupExportSchema.safeParse({
      ...sampleBackup,
      users: [{ ...buildSampleUser(), passwordHash: 'scrypt$00$11' }]
    }).success).toBe(false);
    expect(AdminSanitizedBackupExportSchema.safeParse({
      ...sampleBackup,
      managedAiConfigs: [{ ...buildSampleAiConfig(), apiKey: 'sk-raw-secret-must-not-export-123456' }]
    }).success).toBe(false);

    // Explicit confirm required for restore
    expect(AdminRestoreBackupRequestSchema.safeParse({
      confirm: 'YES',
      backup: sampleBackup
    }).success).toBe(false);
    expect(AdminRestoreBackupRequestSchema.safeParse({
      confirm: 'RESTORE_CONFIRMED',
      mode: 'merge',
      dryRun: true,
      backup: sampleBackup
    }).success).toBe(true);

    // Explicit confirm + matching source input required for v1.4.3 import
    expect(AdminLegacyV1ImportRequestSchema.safeParse({
      confirm: 'IMPORT_LEGACY_V1_CONFIRMED',
      sourceType: 'sqlite_v1_4_3'
    }).success).toBe(false);
    expect(AdminLegacyV1ImportRequestSchema.safeParse({
      confirm: 'IMPORT_LEGACY_V1_CONFIRMED',
      sourceType: 'sqlite_v1_4_3',
      sourcePath: '/data/legacy-1.4.3.db',
      dryRun: true
    }).success).toBe(true);
    expect(AdminLegacyV1ImportRequestSchema.safeParse({
      confirm: 'IMPORT_LEGACY_V1_CONFIRMED',
      sourceType: 'account_json_v1',
      payload: { version: '1.0.0', readings: [] }
    }).success).toBe(true);
  });
});

describe('Sync Protocol v3, WebDAV/S3 E2EE & .yijing v2 Archive contracts', () => {
  it('validates Sync Protocol v3 preflight and monotonic syncSeq push/pull payloads', () => {
    expect(SYNC_PROTOCOL_VERSION).toBe(3);
    expect(SyncConflictDecisionSchema.options).toEqual(['local', 'cloud', 'both']);

    const preflightRes = SyncPreflightResponseSchema.parse({
      ok: true,
      protocolVersion: 3,
      serverCursor: 42,
      serverTime: NOW_ISO,
      toPushCount: 2,
      toPullCount: 1,
      conflicts: [
        {
          entity: 'readings',
          key: 'YJ-20261225-A1B2C3',
          local: {
            entity: 'readings',
            key: 'YJ-20261225-A1B2C3',
            syncSeq: 40,
            updatedAt: NOW_ISO,
            contentHash: '1'.repeat(32),
            deleted: false
          },
          cloud: {
            entity: 'readings',
            key: 'YJ-20261225-A1B2C3',
            syncSeq: 41,
            updatedAt: LATER_ISO,
            contentHash: '2'.repeat(32),
            deleted: false
          }
        }
      ],
      cloudKeys: []
    });
    expect(preflightRes.serverCursor).toBe(42);

    const pushPullReq = SyncPushPullRequestSchema.parse({
      cursor: 41,
      deviceId: 'tauri-win-01',
      changes: {
        readings: [],
        verifications: [],
        interpretations: [],
        strategies: [],
        aiConfigs: []
      },
      tombstones: [
        { entity: 'readings', key: 'YJ-20261201-OLD001', deletedAt: NOW_ISO, cleared: true }
      ],
      conflictDecisions: [
        { entity: 'readings', key: 'YJ-20261225-A1B2C3', decision: 'both' }
      ],
      includeAiKeys: true
    });
    expect(pushPullReq.protocolVersion).toBe(3);
    expect(pushPullReq.cursor).toBe(41);

    // Rejects legacy protocol version or negative/non-integer cursor
    expect(SyncPushPullRequestSchema.safeParse({
      protocolVersion: 2,
      cursor: 0,
      deviceId: 'dev-1',
      changes: {}
    }).success).toBe(false);
    expect(SyncPushPullRequestSchema.safeParse({
      cursor: -1,
      deviceId: 'dev-1',
      changes: {}
    }).success).toBe(false);
    expect(SyncPushPullRequestSchema.safeParse({
      cursor: 1.5,
      deviceId: 'dev-1',
      changes: {}
    }).success).toBe(false);

    // Managed/global AI config must never leak into personal Sync v3 payload
    expect(SyncPushPullRequestSchema.safeParse({
      cursor: 10,
      deviceId: 'dev-1',
      changes: {
        aiConfigs: [{
          name: 'Global Managed',
          provider: 'deepseek',
          baseUrl: 'https://api.deepseek.com/v1',
          hasApiKey: true,
          model: 'deepseek-flash',
          contextWindow: 1048576,
          reasoningEffort: 'auto',
          isActive: true,
          isManaged: true,
          createdAt: NOW_ISO,
          updatedAt: NOW_ISO,
          deletedAt: null
        }]
      }
    }).success).toBe(false);

    const emptyEntityReport = { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 };
    const pushPullRes = SyncPushPullResponseSchema.parse({
      ok: true,
      protocolVersion: 3,
      nextCursor: 43,
      serverTime: LATER_ISO,
      changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
      tombstones: [],
      report: {
        pushed: 0,
        pulled: 0,
        merged: 0,
        conflictCount: 0,
        unchangedCount: 0,
        idempotent: true,
        byEntity: {
          readings: emptyEntityReport,
          verifications: emptyEntityReport,
          interpretations: emptyEntityReport,
          strategies: emptyEntityReport,
          aiConfigs: emptyEntityReport
        }
      },
      strategyDeployment: {
        revision: 2,
        strategy: buildSampleStrategyProfile()
      }
    });
    expect(pushPullRes.nextCursor).toBe(43);
  });

  it('validates WebDAV/S3 E2EE targets, KDF bounds, encrypted envelopes, manifest & delta payloads', () => {
    expect(CloudSyncTargetConfigSchema.safeParse({
      provider: 'webdav',
      endpointUrl: 'https://dav.jianguoyun.com/dav/',
      username: 'user@example.com',
      password: 'app-password-token'
    }).success).toBe(true);
    // Loopback HTTP allowed for self-hosted/local testing
    expect(CloudSyncTargetConfigSchema.safeParse({
      provider: 'webdav',
      endpointUrl: 'http://127.0.0.1:8080/dav/',
      username: 'dev'
    }).success).toBe(true);
    // Public HTTP rejected
    expect(CloudSyncTargetConfigSchema.safeParse({
      provider: 'webdav',
      endpointUrl: 'http://dav.example.com/dav/',
      username: 'user'
    }).success).toBe(false);

    expect(CloudSyncTargetConfigSchema.safeParse({
      provider: 's3',
      endpointUrl: 'https://s3.us-east-1.amazonaws.com',
      region: 'us-east-1',
      bucket: 'my-yijing-vault-2026',
      accessKeyId: 'AKIAEXAMPLE123'
    }).success).toBe(true);
    // Invalid S3 bucket uppercase rejected
    expect(CloudSyncTargetConfigSchema.safeParse({
      provider: 's3',
      endpointUrl: 'https://s3.us-east-1.amazonaws.com',
      bucket: 'INVALID_BUCKET',
      accessKeyId: 'AKIAEXAMPLE123'
    }).success).toBe(false);

    const pbkdf2 = KdfParamsSchema.parse({
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations: 600000,
      salt: BASE64_16_BYTES
    });
    expect(pbkdf2.name).toBe('PBKDF2');
    // Weak PBKDF2 iterations or short salt rejected
    expect(KdfParamsSchema.safeParse({
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations: 50000,
      salt: BASE64_16_BYTES
    }).success).toBe(false);
    expect(KdfParamsSchema.safeParse({
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations: 600000,
      salt: BASE64_8_BYTES
    }).success).toBe(false);

    expect(KdfParamsSchema.safeParse({
      name: 'Argon2id',
      memoryKiB: 65536,
      iterations: 3,
      parallelism: 1,
      salt: BASE64_16_BYTES
    }).success).toBe(true);

    // AES-GCM IV must be strictly 12 bytes and ciphertext >= 17 bytes
    expect(EncryptedBlobEnvelopeSchema.safeParse({
      version: 1,
      kdf: pbkdf2,
      cipher: { name: 'AES-GCM', iv: BASE64_12_BYTES },
      ciphertext: BASE64_17_BYTES,
      sha256: SHA256_SAMPLE
    }).success).toBe(true);
    expect(EncryptedBlobEnvelopeSchema.safeParse({
      version: 1,
      cipher: { name: 'AES-GCM', iv: BASE64_16_BYTES },
      ciphertext: BASE64_17_BYTES
    }).success).toBe(false);
    expect(EncryptedBlobEnvelopeSchema.safeParse({
      version: 1,
      cipher: { name: 'AES-GCM', iv: BASE64_12_BYTES },
      ciphertext: BASE64_8_BYTES
    }).success).toBe(false);

    const manifest = CloudSyncManifestSchema.parse({
      schemaVersion: 1,
      kdf: pbkdf2,
      latestSnapshot: {
        id: 'snap-0001',
        path: 'snapshots/snap-0001.enc',
        baseSeq: 50,
        sha256: SHA256_SAMPLE,
        createdAt: NOW_ISO,
        sizeBytes: 4096
      },
      devices: {
        'desktop-win': { lastSeq: 55, updatedAt: NOW_ISO },
        'mobile-ios': { lastSeq: 52, updatedAt: NOW_ISO }
      },
      updatedAt: NOW_ISO
    });
    expect(manifest.devices['desktop-win']?.lastSeq).toBe(55);

    expect(CloudDeltaPayloadSchema.safeParse({
      schemaVersion: 1,
      deviceId: 'desktop-win',
      fromSeq: 50,
      toSeq: 55,
      createdAt: NOW_ISO,
      changes: {}
    }).success).toBe(true);
    expect(CloudDeltaPayloadSchema.safeParse({
      schemaVersion: 1,
      deviceId: 'desktop-win',
      fromSeq: 60,
      toSeq: 55,
      createdAt: NOW_ISO,
      changes: {}
    }).success).toBe(false);
  });

  it('validates .yijing v2 plain/encrypted archives and accurately detects legacy v1 backups', () => {
    const v2Plain = {
      format: 'yijing-archive' as const,
      schemaVersion: 2 as const,
      encrypted: false as const,
      scope: 'full' as const,
      includeAiKeys: false,
      exportedAt: NOW_ISO,
      appVersion: '2.0.0',
      checksum: SHA256_SAMPLE,
      data: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
    };
    expect(YijingArchiveEnvelopeSchema.safeParse(v2Plain).success).toBe(true);
    expect(detectArchiveEnvelopeKind(v2Plain)).toBe('v2-plain');

    const v2Encrypted = {
      format: 'yijing-archive-encrypted' as const,
      schemaVersion: 2 as const,
      encrypted: true as const,
      scope: 'account' as const,
      includeAiKeys: true,
      exportedAt: NOW_ISO,
      appVersion: '2.0.0',
      envelope: {
        version: 1 as const,
        kdf: { name: 'PBKDF2' as const, hash: 'SHA-256' as const, iterations: 600000, salt: BASE64_16_BYTES },
        cipher: { name: 'AES-GCM' as const, iv: BASE64_12_BYTES },
        ciphertext: BASE64_17_BYTES
      }
    };
    expect(YijingArchiveEnvelopeSchema.safeParse(v2Encrypted).success).toBe(true);
    expect(detectArchiveEnvelopeKind(v2Encrypted)).toBe('v2-encrypted');

    // Legacy v1 encrypted matching web/backup-crypto.js
    const legacyV1Encrypted = {
      format: 'yijing-backup-encrypted' as const,
      version: 1 as const,
      kdf: { name: 'PBKDF2' as const, hash: 'SHA-256' as const, iterations: 600000, salt: BASE64_16_BYTES },
      cipher: { name: 'AES-GCM' as const, iv: BASE64_12_BYTES },
      data: BASE64_17_BYTES
    };
    expect(YijingArchiveEnvelopeSchema.safeParse(legacyV1Encrypted).success).toBe(true);
    expect(detectArchiveEnvelopeKind(legacyV1Encrypted)).toBe('legacy-v1-encrypted');

    // Legacy v1 plain matching exportAccountBundle()
    const legacyV1Plain = {
      version: '1.0.0' as const,
      exportedAt: NOW_ISO,
      ownerId: 'local',
      readings: [],
      verifications: [],
      interpretations: [],
      strategies: [],
      aiConfigs: []
    };
    expect(YijingArchiveEnvelopeSchema.safeParse(legacyV1Plain).success).toBe(true);
    expect(detectArchiveEnvelopeKind(legacyV1Plain)).toBe('legacy-v1-plain');

    // Malformed v2 archive must NOT silently fall through to legacy v1
    expect(detectArchiveEnvelopeKind({
      format: 'yijing-archive',
      schemaVersion: 2,
      encrypted: false,
      version: '1.0.0',
      exportedAt: NOW_ISO
    })).toBe('unknown');
  });
});

describe('Architecture hygiene: zero CLI and zero Agent Skill installer contracts', () => {
  it('exports zero CLI, Skill, or Harness schemas or constants', () => {
    const exportedNames = Object.keys(contracts);
    expect(exportedNames.length).toBeGreaterThan(50);

    const forbidden = exportedNames.filter((name) => /cli|skill|harness/i.test(name));
    expect(forbidden).toEqual([]);
  });
});
