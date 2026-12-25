import { z } from 'zod';
import { IsoDateTimeSchema } from './common.js';

export const RESERVED_USERNAMES = [
  'local',
  'system',
  '__global_default__',
  '__global_ai__'
] as const;

export const VALID_AVATAR_PRESETS = [
  'taiji',
  'qian',
  'kun',
  'cinnabar',
  'indigo',
  'jade',
  'ochre',
  'plum'
] as const;

export const MAX_AVATAR_URL_BYTES = 163840;

const RESERVED_USERNAME_SET = new Set<string>(RESERVED_USERNAMES);
const AVATAR_PRESET_SET = new Set<string>(VALID_AVATAR_PRESETS);
const AVATAR_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const UTF8_ENCODER = new TextEncoder();

/**
 * Validated username matching v1.4.3 auth.mjs rules (2-32 non-whitespace chars, no @, non-reserved).
 */
export const UsernameSchema = z.string().trim().min(2).max(32).superRefine((val, ctx) => {
  if (/\s/.test(val) || CONTROL_CHAR_RE.test(val)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '用户名不能包含空白或控制字符' });
  }
  if (val.includes('@')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '用户名不能包含 @ 字符' });
  }
  if (RESERVED_USERNAME_SET.has(val.toLowerCase())) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '该用户名为系统保留标识' });
  }
});

/**
 * Validated email address (RFC length limit 254).
 */
export const EmailSchema = z.string().trim().toLowerCase().email().max(254);

/**
 * Strong password requirement: 8-128 chars with at least one ASCII letter and one digit.
 */
export const PasswordSchema = z.string().min(8).max(128).refine(
  (val) => /[A-Za-z]/.test(val) && /[0-9]/.test(val),
  { message: '密码至少 8 位，且需同时包含字母和数字' }
);

/**
 * Safe avatar field: empty, built-in `preset:<id>`, or PNG/JPEG/WebP base64 data URL <= 160KB.
 * Rejects external HTTP(S) links and SVG data URLs to prevent tracking/XSS.
 */
export const AvatarUrlSchema = z.string().trim().superRefine((val, ctx) => {
  if (!val) return;
  if (val.startsWith('preset:')) {
    const presetId = val.slice('preset:'.length);
    if (!AVATAR_PRESET_SET.has(presetId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '未知的头像预设样式' });
    }
    return;
  }
  if (!AVATAR_DATA_URL_RE.test(val)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '头像仅支持内置预设或 PNG/JPEG/WebP Base64 图片（禁止外链与 SVG）'
    });
    return;
  }
  if (UTF8_ENCODER.encode(val).length > MAX_AVATAR_URL_BYTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '头像图片编码体积超出 160KB 上限'
    });
  }
});

/**
 * User RBAC role.
 */
export const UserRoleSchema = z.enum(['user', 'admin']);
export type UserRole = z.infer<typeof UserRoleSchema>;

/**
 * User account lifecycle status.
 */
export const UserStatusSchema = z.enum(['active', 'pending', 'rejected', 'disabled']);
export type UserStatus = z.infer<typeof UserStatusSchema>;

/**
 * Five site registration governance modes matching v1.4.3 schema.mjs.
 */
export const RegistrationModeSchema = z.enum([
  'open',
  'approval',
  'invite_only',
  'invite_or_approval',
  'closed'
]);
export type RegistrationMode = z.infer<typeof RegistrationModeSchema>;

/**
 * Persisted invitation status (active or manually revoked).
 */
export const InvitationStatusSchema = z.enum(['active', 'revoked']);
export type InvitationStatus = z.infer<typeof InvitationStatusSchema>;

/**
 * Computed effective status for an invitation code.
 */
export const InvitationEffectiveStatusSchema = z.enum([
  'active',
  'exhausted',
  'expired',
  'revoked'
]);
export type InvitationEffectiveStatus = z.infer<typeof InvitationEffectiveStatusSchema>;

/**
 * Persisted site access code status.
 */
export const AccessCodeStatusSchema = z.enum(['active', 'revoked']);
export type AccessCodeStatus = z.infer<typeof AccessCodeStatusSchema>;

/**
 * Computed effective status for a site access code.
 */
export const AccessCodeEffectiveStatusSchema = z.enum([
  'active',
  'exhausted',
  'expired',
  'revoked'
]);
export type AccessCodeEffectiveStatus = z.infer<typeof AccessCodeEffectiveStatusSchema>;

/**
 * Public user record (strictly forbids passwordHash leakage).
 */
export const UserRecordSchema = z.object({
  id: z.string().min(1).max(128),
  username: z.string().min(2).max(32),
  email: z.string().email().max(254).nullable(),
  displayName: z.string().min(1).max(64),
  role: UserRoleSchema,
  status: UserStatusSchema,
  bio: z.string().max(500),
  avatarUrl: AvatarUrlSchema.nullable(),
  invitedBy: z.string().min(1).max(128).nullable(),
  inviterName: z.string().max(64).nullable(),
  inviteCode: z.string().max(64).nullable(),
  registerNote: z.string().max(500),
  reviewedBy: z.string().min(1).max(128).nullable(),
  reviewerName: z.string().max(64).nullable(),
  reviewedAt: IsoDateTimeSchema.nullable(),
  reviewNote: z.string().max(500),
  lastLoginAt: IsoDateTimeSchema.nullable(),
  loginCount: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema
}).strict();
export type UserRecord = z.infer<typeof UserRecordSchema>;

/**
 * Site-wide registration, invitation, and access-gate policy.
 */
export const AuthPolicySchema = z.object({
  registrationMode: RegistrationModeSchema,
  allowUserInvite: z.boolean(),
  userInviteQuota: z.number().int().min(0).max(1000),
  userInviteAutoApprove: z.boolean(),
  requireEmailOnRegister: z.boolean(),
  requireReasonOnApproval: z.boolean(),
  requireLoginToAccess: z.boolean(),
  allowAccessCode: z.boolean(),
  accessCodeSessionHours: z.number().int().min(1).max(720)
}).strict();
export type AuthPolicy = z.infer<typeof AuthPolicySchema>;

/**
 * Multi-device user session metadata (strictly forbids tokenHash leakage).
 */
export const SessionRecordSchema = z.object({
  id: z.string().min(1).max(128),
  userId: z.string().min(1).max(128).optional(),
  deviceLabel: z.string().max(120),
  ip: z.string().max(64),
  userAgent: z.string().max(240),
  createdAt: IsoDateTimeSchema,
  lastSeenAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  isCurrent: z.boolean().optional()
}).strict();
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

/**
 * Individual redemption record attached to an invitation code.
 */
export const InvitationUsageRecordSchema = z.object({
  id: z.number().int().positive(),
  userId: z.string().min(1).max(128),
  username: z.string().min(1).max(32),
  displayName: z.string().max(64),
  usedAt: IsoDateTimeSchema
});
export type InvitationUsageRecord = z.infer<typeof InvitationUsageRecordSchema>;

/**
 * Invitation code record with computed effective status and usage history.
 */
export const InvitationRecordSchema = z.object({
  id: z.string().min(1).max(128),
  code: z.string().min(4).max(64),
  createdBy: z.string().min(1).max(128),
  createdByName: z.string().max(64),
  createdByRole: UserRoleSchema,
  role: UserRoleSchema,
  autoApprove: z.boolean(),
  maxUses: z.number().int().min(0).max(10000),
  usedCount: z.number().int().nonnegative(),
  remainingUses: z.number().int().nonnegative().nullable(),
  boundEmail: z.string().email().max(254).nullable(),
  note: z.string().max(200),
  status: InvitationStatusSchema,
  effectiveStatus: InvitationEffectiveStatusSchema,
  expiresAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  usages: z.array(InvitationUsageRecordSchema)
});
export type InvitationRecord = z.infer<typeof InvitationRecordSchema>;

/**
 * Individual redemption log entry for a site access code.
 */
export const AccessCodeUsageRecordSchema = z.object({
  id: z.number().int().positive(),
  ip: z.string().max(64).nullable(),
  deviceLabel: z.string().max(120),
  usedAt: IsoDateTimeSchema
});
export type AccessCodeUsageRecord = z.infer<typeof AccessCodeUsageRecordSchema>;

/**
 * Site access code record for gated guest pass access.
 */
export const AccessCodeRecordSchema = z.object({
  id: z.string().min(1).max(128),
  code: z.string().min(4).max(64),
  createdBy: z.string().min(1).max(128),
  createdByName: z.string().max(64),
  maxUses: z.number().int().min(0).max(10000),
  usedCount: z.number().int().nonnegative(),
  remainingUses: z.number().int().nonnegative().nullable(),
  sessionHours: z.number().int().min(1).max(720),
  note: z.string().max(200),
  status: AccessCodeStatusSchema,
  effectiveStatus: AccessCodeEffectiveStatusSchema,
  expiresAt: IsoDateTimeSchema.nullable(),
  lastUsedAt: IsoDateTimeSchema.nullable(),
  activeSessionsCount: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  usages: z.array(AccessCodeUsageRecordSchema)
});
export type AccessCodeRecord = z.infer<typeof AccessCodeRecordSchema>;

/**
 * Active guest pass session issued after verifying a site access code (forbids tokenHash).
 */
export const AccessCodeSessionRecordSchema = z.object({
  id: z.string().min(1).max(128),
  accessCodeId: z.string().min(1).max(128),
  code: z.string().min(4).max(64),
  note: z.string().max(200),
  maxUses: z.number().int().min(0).max(10000),
  usedCount: z.number().int().nonnegative(),
  remainingUses: z.number().int().nonnegative().nullable(),
  sessionHours: z.number().int().min(1).max(720),
  ip: z.string().max(64).nullable().optional(),
  userAgent: z.string().max(240).optional(),
  lastSeenAt: IsoDateTimeSchema.nullable().optional(),
  expiresAt: IsoDateTimeSchema,
  createdAt: IsoDateTimeSchema
}).strict();
export type AccessCodeSessionRecord = z.infer<typeof AccessCodeSessionRecordSchema>;

/**
 * Request body for password login via username or email.
 */
export const LoginRequestSchema = z.object({
  account: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
  deviceLabel: z.string().trim().max(120).optional(),
  claimLocalData: z.boolean().optional()
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/**
 * Request body for account registration under the active AuthPolicy.
 */
export const RegisterRequestSchema = z.object({
  username: UsernameSchema,
  email: EmailSchema.nullable().optional(),
  password: PasswordSchema,
  displayName: z.string().trim().min(1).max(64).optional(),
  inviteCode: z.string().trim().max(64).optional(),
  registerNote: z.string().trim().max(500).optional(),
  deviceLabel: z.string().trim().max(120).optional(),
  claimLocalData: z.boolean().optional()
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

/**
 * Request body to verify/redeem a site access code for a guest pass session.
 */
export const AccessCodeVerifyRequestSchema = z.object({
  code: z.string().trim().min(4).max(64)
});
export type AccessCodeVerifyRequest = z.infer<typeof AccessCodeVerifyRequestSchema>;

/**
 * Request body for updating user profile metadata and/or changing password.
 */
export const UpdateProfileRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  email: EmailSchema.nullable().optional(),
  bio: z.string().trim().max(500).optional(),
  avatarUrl: AvatarUrlSchema.nullable().optional(),
  currentPassword: z.string().min(1).max(128).optional(),
  newPassword: PasswordSchema.optional(),
  revokeOtherSessions: z.boolean().optional()
}).superRefine((val, ctx) => {
  if (val.newPassword && !val.currentPassword) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['currentPassword'],
      message: '修改密码必须提供当前密码'
    });
  }
});
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;

/**
 * Per-account summary metrics returned by GET /api/auth/me.
 */
export const UserAccountStatsSchema = z.object({
  readingsCount: z.number().int().nonnegative(),
  verifiedCount: z.number().int().nonnegative(),
  accuracyRate: z.number().min(0).max(1),
  activeStrategyVersion: z.number().int().positive(),
  activeSessionsCount: z.number().int().nonnegative(),
  inviteCreatedCount: z.number().int().nonnegative(),
  inviteUsedTotal: z.number().int().nonnegative(),
  inviteQuotaRemaining: z.number().int().nonnegative().nullable()
});
export type UserAccountStats = z.infer<typeof UserAccountStatsSchema>;

/**
 * Request body to clear a user's persisted readings/interpretations with password verification.
 */
export const ClearUserDataRequestSchema = z.object({
  password: z.string().min(1).max(128),
  includeStrategies: z.boolean().default(false)
});
export type ClearUserDataRequest = z.infer<typeof ClearUserDataRequestSchema>;

/**
 * Request body for self-service account deletion with password verification.
 */
export const SelfDeleteAccountRequestSchema = z.object({
  password: z.string().min(1).max(128)
});
export type SelfDeleteAccountRequest = z.infer<typeof SelfDeleteAccountRequestSchema>;
