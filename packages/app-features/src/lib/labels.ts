import type {
  AdminWorkspaceId,
  AnnouncementLevel,
  CastingMethod,
  DivinationMode,
  IllnessDuration,
  RegistrationMode,
  SubjectRole,
  TimingMatch,
  VerificationOutcome
} from '@yijing/contracts';
import type { BadgeTone } from '@yijing/ui';

/** 三大易学派别中文名称。 */
export const SCHOOL_LABELS: Record<DivinationMode, string> = {
  liuyao: '京房纳甲六爻',
  meihua: '梅花易数',
  zhouyi: '周易古筮'
};

/** 三大易学派别简明标签。 */
export const SCHOOL_SHORT_LABELS: Record<DivinationMode, string> = {
  liuyao: '六爻',
  meihua: '梅花',
  zhouyi: '周易'
};

/** 起卦方式中文名称。 */
export const METHOD_LABELS: Record<CastingMethod, string> = {
  coins: '三钱摇卦',
  dayan: '大衍筮法',
  time: '时间起卦',
  numbers: '报数起卦',
  text: '字占起卦',
  manual: '手动选爻'
};

/** 占问主体角色选项（自占/代占）。 */
export const SUBJECT_ROLE_OPTIONS: readonly { value: SubjectRole; label: string; hint: string }[] = [
  { value: 'self', label: '自占（本人之事）', hint: '以世爻为主体，按门类取主用神' },
  { value: 'parent', label: '代占父母 / 长辈', hint: '以父母爻为用神' },
  { value: 'spouse_wife', label: '代占妻子 / 女友', hint: '以妻财爻为用神' },
  { value: 'spouse_husband', label: '代占丈夫 / 男友', hint: '以官鬼爻为用神' },
  { value: 'child', label: '代占子女 / 晚辈', hint: '以子孙爻为用神' },
  { value: 'sibling', label: '代占兄弟 / 同辈', hint: '以兄弟爻为用神' },
  { value: 'other', label: '代占他人 / 合作方', hint: '以应爻为用神' }
];

/** 占病急慢分类。 */
export const ILLNESS_DURATION_OPTIONS: readonly { value: IllnessDuration; label: string; hint: string }[] = [
  { value: 'acute', label: '近病（急性突发）', hint: '《增删卜易》：近病逢空逢冲则愈' },
  { value: 'chronic', label: '久病（慢性迁延）', hint: '《增删卜易》：久病忌空破与冲散，重用神根气' }
];

/** 验卦结果标签与语义色阶。 */
export const OUTCOME_META: Record<VerificationOutcome, { label: string; tone: BadgeTone }> = {
  pending: { label: '待验', tone: 'neutral' },
  accurate: { label: '准确应验', tone: 'good' },
  partial: { label: '部分应验', tone: 'warn' },
  inaccurate: { label: '存在偏差', tone: 'danger' }
};

/** 应期吻合度标签。 */
export const TIMING_MATCH_LABELS: Record<TimingMatch, string> = {
  exact: '应期吻合',
  early: '实际偏早',
  late: '实际偏晚',
  missed: '未如期应验',
  na: '暂不适用'
};

/** 五种站点注册治理模式说明（用于 SiteAccessGate 横幅与 Admin 配置）。 */
export const REGISTRATION_MODE_META: Record<
  RegistrationMode,
  { label: string; banner: string; allowRegister: boolean; requireInvite: boolean; tone: BadgeTone }
> = {
  open: {
    label: '开放注册',
    banner: '当前站点开放自由注册，填写账户信息后即可立即启用。',
    allowRegister: true,
    requireInvite: false,
    tone: 'good'
  },
  approval: {
    label: '审批制注册',
    banner: '当前站点启用人工审批注册：提交申请后需管理员审核通过方可登录。',
    allowRegister: true,
    requireInvite: false,
    tone: 'warn'
  },
  invite_only: {
    label: '仅限邀请码注册',
    banner: '当前站点仅接受受邀注册，请输入有效邀请码完成核验后再提交注册。',
    allowRegister: true,
    requireInvite: true,
    tone: 'info'
  },
  invite_or_approval: {
    label: '邀请码直通 / 审批备选',
    banner: '填写有效邀请码可免审直通；无邀请码亦可提交申请并说明理由等待审批。',
    allowRegister: true,
    requireInvite: false,
    tone: 'info'
  },
  closed: {
    label: '关闭新用户注册',
    banner: '当前站点已关闭公开注册，仅支持已有账号登录或持站点访问码进入。',
    allowRegister: false,
    requireInvite: false,
    tone: 'danger'
  }
};

/** 公告严重级别对应 Badge 色阶。 */
export const ANNOUNCEMENT_LEVEL_TONE: Record<AnnouncementLevel, BadgeTone> = {
  info: 'info',
  success: 'good',
  warning: 'warn',
  danger: 'danger'
};

/** 5 大管理工作区中文导航标题。 */
export const ADMIN_WORKSPACE_META: Record<AdminWorkspaceId, { label: string; description: string }> = {
  users_access: {
    label: '用户与准入治理',
    description: '用户目录与批量 RBAC、五模式注册策略、待审队列、邀请码与站点访问码'
  },
  managed_ai: {
    label: '托管 AI 枢纽',
    description: '站点托管 AI 渠道池、定向下发策略、日配额限制、连通探测与调用日志'
  },
  strategy_cohort: {
    label: '策略与群组进化',
    description: '全局默认策略、跨用户验卦群组统计、定向优化提案下发与一键回滚'
  },
  announcements_audit: {
    label: '公告与安全审计',
    description: '全站公告发布排期与可按 requestId 追踪的安全审计日志'
  },
  system_data: {
    label: '系统健康与数据治理',
    description: '运行健康与 Vault 诊断、一致性对账、脱敏全站备份恢复与 v1.4.3 迁移导入'
  }
};
