/**
 * @fileoverview 易道卷宗 Web 前端主控模块（纯原生 ES Modules，零外部依赖）。
 * 涵盖全局右侧滑出 AI 快捷配置抽屉、诚心起卦一屏闭环、左盘粘性固定 + 右断四子页签、六十四卦藏经阁、主从双栏卦簿复盘与策略演进分治工作台。
 */

import {
  lookupRuleDoc,
  renderBronzeCoinSvg,
  renderHexagramSvg,
  renderInlineYaoSvg
} from './hexagram-svg.js';
import {
  createLocalDataClient,
  fetchRemoteSyncSnapshot,
  loadStoragePrefs,
  normalizeServerUrl,
  probeServerHealth,
  saveStoragePrefs,
  STORAGE_PREFS_KEY,
  syncWithAccountServer
} from './local-store.js';
import { bumpAllSyncRecords, bumpSyncSnapshot, filterSyncSnapshot, findSyncConflicts, mergeSyncConflicts, pickSyncSnapshot } from './sync-batches.mjs';
import {
  buildOfflineLocalInterpretation,
  castOfflineSingleStep,
  classifyQuestionOffline,
  CUSTOM_YONGSHEN_OPTIONS,
  divineOffline,
  exportOfflineChartHtml,
  FEEDBACK_TAG_GUIDE,
  FEEDBACK_TAGS_BY_MODE,
  getOfflineHexagramDetail,
  getOfflineMeta,
  inspectQuestionClarityOffline,
  OFFLINE_PROVIDER_PRESETS,
  probeBrowserDirectAi,
  streamBrowserDirectAi
} from './offline-engine.js';
import { createStrategyController } from './strategy-view.js';
import { createAdminController } from './admin-view.js';
import { resolveClientRuntimeDisplay, resolveClientServerSettings, saveClientServerOverride, validateClientServerUrl } from './client-server.mjs';
import { decryptBackup, encryptBackup, isEncryptedBackup } from './backup-crypto.js';

const LEGACY_LEDGER_STORAGE_KEY = 'yijing_divination_ledger_v1';
const THEME_STORAGE_KEY = 'yijing_divination_theme_v1';
const SIDEBAR_STORAGE_KEY = 'yijing_sidebar_collapsed_v1';
const ANNOUNCEMENT_DISMISSED_KEY = 'yijing_dismissed_announcements_v1';

const SITE_ANN_LEVEL_LABELS = {
  info: '常规通知',
  success: '更新喜讯',
  warning: '维护提醒',
  danger: '紧急公告'
};

const VIEW_META = {
  cast: { title: '诚心起卦', sub: '京房六爻 · 梅花易数 · 周易古筮' },
  workbench: { title: '排盘解卦', sub: '左盘右断 · 规则证据链 · AI 同盘追问' },
  library: { title: '六十四卦典籍', sub: '《周易》本经十翼 · 八宫世应 · 静态纳甲' },
  ledger: { title: '卦簿与验卦', sub: '历史卦录归档 · 结构化验卦复盘' },
  strategy: { title: '策略演进', sub: '验卦洞察 · 手动微调 · 提案搜索撤回' },
  settings: { title: '设置', sub: '外观 · AI 配置 · 数据 · 关于 · 开源' },
  admin: { title: '管理后台', sub: '用户治理 · AI 统一托管 · 系统公告 · 定向决策' }
};

const ADMIN_SCOPE_META = {
  global_default: {
    label: '更新全局默认策略',
    desc: '只更新新账号的初始模板和本地默认策略，不更改任何已有账号（包括管理员）。'
  },
  selected_users: {
    label: '推送至所选用户',
    desc: '仅将新决策策略精准推送激活至当前选定的目标用户，其他用户保持原策略不受影响。'
  },
  all_users: {
    label: '全站用户同步升级',
    desc: '同步为全站全部活跃用户创建并激活本次优化策略版本，实现全站统一决策升级。'
  }
};

const AUDIT_ACTION_META = {
  'auth.login': { label: '登录成功', tone: 'auth' },
  'auth.login_failed': { label: '登录失败', tone: 'danger' },
  'auth.login_locked': { label: '账号临时锁定', tone: 'danger' },
  'auth.register': { label: '账号注册', tone: 'auth' },
  'auth.register_pending': { label: '注册待审', tone: 'auth' },
  'auth.logout': { label: '退出登录', tone: 'auth' },
  'auth.profile_update': { label: '资料变更', tone: 'strategy' },
  'auth.password_change': { label: '密码变更', tone: 'strategy' },
  'auth.session_revoke': { label: '会话吊销', tone: 'danger' },
  'auth.sessions_revoke_others': { label: '下线其他设备', tone: 'danger' },
  'account.export': { label: '个人导出', tone: 'sync' },
  'account.import': { label: '个人导入', tone: 'sync' },
  'account.clear_data': { label: '清空个人数据', tone: 'danger' },
  'account.self_delete': { label: '用户自注销', tone: 'danger' },
  'sync.merge': { label: '云端同步', tone: 'sync' },
  'invite.create': { label: '生成邀请码', tone: 'auth' },
  'invite.update': { label: '更新邀请码', tone: 'strategy' },
  'invite.revoke': { label: '吊销邀请码', tone: 'danger' },
  'invite.delete': { label: '删除邀请码', tone: 'danger' },
  'invite.redeem': { label: '核销邀请码', tone: 'sync' },
  'auth.access_code_redeem': { label: '访问码通行', tone: 'auth' },
  'auth.access_code_logout': { label: '退出访问码', tone: 'auth' },
  'auth.profile_update': { label: '更新资料', tone: 'auth' },
  'access_code.create': { label: '签发访问码', tone: 'auth' },
  'access_code.update': { label: '更新访问码', tone: 'strategy' },
  'access_code.revoke': { label: '吊销访问码', tone: 'danger' },
  'access_code.delete': { label: '删除访问码', tone: 'danger' },
  'admin.settings_update': { label: '更新注册与门禁策略', tone: 'strategy' },
  'admin.user_create': { label: '新建用户', tone: 'auth' },
  'admin.user_update': { label: '变更用户', tone: 'strategy' },
  'admin.user_approve': { label: '审核通过', tone: 'auth' },
  'admin.user_reject': { label: '审核驳回', tone: 'danger' },
  'admin.user_sessions_revoke': { label: '强踢用户会话', tone: 'danger' },
  'admin.user_session_revoke': { label: '强踢单台设备', tone: 'danger' },
  'admin.user_export': { label: '导出用户数据', tone: 'sync' },
  'admin.user_data_clear': { label: '清理用户数据', tone: 'danger' },
  'admin.user_delete': { label: '删除用户', tone: 'danger' },
  'admin.reading_delete': { label: '删除卦录', tone: 'danger' },
  'admin.reading_batch_delete': { label: '批量删卦录', tone: 'danger' },
  'admin.readings_export': { label: '导出所选卦录', tone: 'sync' },
  'strategy.manual_tune': { label: '个人手动微调', tone: 'strategy' },
  'strategy.proposal_rollback': { label: '撤回策略提案', tone: 'strategy' },
  'admin.strategy_optimize': { label: '生成定向提案', tone: 'strategy' },
  'admin.strategy_manual': { label: '管理员手动微调', tone: 'strategy' },
  'admin.strategy_rollback': { label: '回退定向策略', tone: 'strategy' },
  'admin.strategy_apply': { label: '下发定向策略', tone: 'strategy' },
  'admin.ai_config_upsert': { label: '保存托管 AI', tone: 'strategy' },
  'admin.ai_config_update': { label: '更新托管 AI', tone: 'strategy' },
  'admin.ai_config_activate': { label: '设默认托管 AI', tone: 'strategy' },
  'admin.ai_config_delete': { label: '删除托管 AI', tone: 'danger' },
  'admin.ai_config_test': { label: '探测托管 AI', tone: 'sync' },
  'admin.ai_policy_update': { label: '更新 AI 策略', tone: 'strategy' },
  'admin.announcement_create': { label: '发布系统公告', tone: 'auth' },
  'admin.announcement_update': { label: '更新系统公告', tone: 'strategy' },
  'admin.announcement_delete': { label: '删除系统公告', tone: 'danger' },
  'admin.backup_export': { label: '全站脱敏备份', tone: 'strategy' },
  'skill.install': { label: '安装 Skill', tone: 'sync' },
  'skill.uninstall': { label: '卸载 Skill', tone: 'danger' }
};

const REGISTRATION_POLICY_META = {
  open: {
    label: '开放注册',
    desc: '允许任意新用户直接注册并即时登录使用。',
    tone: 'good'
  },
  approval: {
    label: '注册需审核',
    desc: '新用户提交注册申请后，须等待管理员审核通过后方可登录。',
    tone: 'warn'
  },
  invite_only: {
    label: '仅限邀请码',
    desc: '仅凭有效邀请码方可提交注册申请，未持邀请码不可注册。',
    tone: 'info'
  },
  invite_or_approval: {
    label: '邀请直通·无码审核',
    desc: '持免审邀请码可即刻激活登录；无邀请码则提交管理员人工审核。',
    tone: 'info'
  },
  closed: {
    label: '暂停注册',
    desc: '系统当前暂未开放新用户注册，已有账号仍可正常登录。',
    tone: 'danger'
  }
};

const AVATAR_PRESETS = [
  { id: 'taiji', symbol: '☯', label: '太极' },
  { id: 'qian', symbol: '☰', label: '乾健' },
  { id: 'kun', symbol: '☷', label: '坤厚' },
  { id: 'cinnabar', symbol: '易', label: '朱砂印' },
  { id: 'indigo', symbol: '爻', label: '青黛' },
  { id: 'jade', symbol: '卦', label: '翡翠' },
  { id: 'ochre', symbol: '道', label: '赭金' },
  { id: 'plum', symbol: '卜', label: '绛梅' }
];

const USER_STATUS_META = {
  active: { label: '正常', cls: 'is-active' },
  pending: { label: '待审核', cls: 'is-pending' },
  rejected: { label: '已驳回', cls: 'is-rejected' },
  disabled: { label: '已禁用', cls: 'is-disabled' }
};

const INVITE_STATUS_META = {
  active: { label: '生效中', cls: 'is-active' },
  exhausted: { label: '已用完', cls: 'is-exhausted' },
  expired: { label: '已过期', cls: 'is-expired' },
  revoked: { label: '已吊销', cls: 'is-disabled' }
};

const SCHOOL_CONFIG = {
  liuyao: {
    name: '京房纳甲六爻',
    shortName: '六爻纳甲',
    methods: [
      { id: 'coins', label: '三钱摇卦' },
      { id: 'dayan', label: '大衍筮法' },
      { id: 'manual', label: '手动录爻' }
    ],
    boundary: '《卜筮正宗》装卦 + 《增删卜易》断法：以月日旺衰、用神飞伏、旬空月破与动变生克为主线，绝不混入梅花体用。'
  },
  meihua: {
    name: '梅花易数',
    shortName: '梅花易数',
    methods: [
      { id: 'time', label: '时间起卦' },
      { id: 'numbers', label: '报数起卦' },
      { id: 'text', label: '汉字起卦' }
    ],
    boundary: '邵雍《梅花易数》体系：先天八卦数起卦、动静定体用、观本互变生克与四季卦气（乾坤无互互其变卦），绝不混入六亲六神。'
  },
  zhouyi: {
    name: '周易古筮',
    shortName: '周易古筮',
    methods: [
      { id: 'dayan', label: '大衍筮法' },
      { id: 'coins', label: '三钱摇卦' },
      { id: 'manual', label: '手动录爻' }
    ],
    boundary: '《周易》本经十翼 + 朱熹《易学启蒙》0~6 爻变占七法（含前十/后十卦及乾用九坤用六），以经解经、观象玩辞。'
  }
};

const LINE_NAMES_ZH = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
const LINE_VALUE_LABELS = {
  6: '老阴 (6 · × 动)',
  7: '少阳 (7 · —)',
  8: '少阴 (8 · --)',
  9: '老阳 (9 · ○ 动)'
};
const PALACE_NAMES = ['全部', '乾', '兑', '离', '震', '巽', '坎', '艮', '坤'];

const OUTCOME_LABELS = {
  pending: '待验证',
  accurate: '准确',
  partial: '部分应验',
  inaccurate: '偏差'
};

const TIMING_LABELS = {
  na: '不适用',
  early: '偏早',
  exact: '吻合',
  late: '偏晚',
  missed: '未应验'
};

const REASONING_LABELS = {
  auto: 'auto',
  off: 'off',
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'max'
};

const ENUM_LABELS = {
  all: '全流派通用',
  liuyao: '京房六爻',
  meihua: '梅花易数',
  zhouyi: '周易古筮',
  coins: '三钱摇卦',
  dayan: '大衍筮法',
  time: '时间起卦',
  numbers: '报数起卦',
  text: '汉字起卦',
  zi_23: '23:00 晚子时换日',
  midnight_00: '00:00 午夜换日',
  zengshan: '《增删卜易》优先',
  bushi: '《卜筮正宗》优先',
  balanced: '平衡折中',
  near_term: '偏近应期',
  conservative: '保守长窗',
  decisive: '直断果决',
  cautious: '审慎提示风险',
  concise: '精简引证',
  standard: '标准引证',
  deep: '深度古注'
};

const POSITIVE_FEEDBACK_TAGS = new Set(['用神准确', '应期准确', '细节精准', '体用准确', '外应吻合', '类象精准', '象辞切事', '时位精准']);

const REDUNDANT_TIMING_TAGS = new Set(['应期准确', '应期偏早', '应期偏晚']);

const PRIMARY_CATEGORY_IDS = ['auto', 'career', 'wealth', 'relationship', 'exam', 'health', 'general'];

const CATEGORY_PANEL_GROUPS = [
  { title: '常用与综合', ids: ['auto', 'general', 'custom'] },
  { title: '事业财帛与学业', ids: ['career', 'wealth', 'cooperation', 'document', 'exam', 'competition'] },
  { title: '感情家庭与健康', ids: ['relationship', 'marriage_male', 'marriage_female', 'health', 'fertility'] },
  { title: '生活出行与事务', ids: ['house', 'travel', 'missing', 'lawsuit'] }
];

const FEEDBACK_TAG_GROUPS = [
  {
    title: '① 说得准的亮点',
    tags: ['细节精准', '用神准确', '体用准确', '外应吻合', '类象精准', '象辞切事', '时位精准']
  },
  {
    title: '② 表达与方向偏差',
    tags: ['断语含糊', '过于乐观', '过于悲观', '用神偏差', '流派不合']
  }
];

const FEEDBACK_ADVANCED_TAGS = [
  '忽视空破',
  '忽视进退神',
  '忽视飞伏',
  '忽视旺衰',
  '忽视体党用党',
  '忽视当位承乘'
];

const FEEDBACK_TAG_SUBTITLES = {
  用神准确: '抓对重点',
  用神偏差: '重点看偏了',
  应期准确: '时间说得准',
  应期偏早: '实际更早到',
  应期偏晚: '实际拖更久',
  忽视空破: '忽略卡顿阻滞',
  忽视进退神: '漏看后劲变化',
  忽视飞伏: '漏看隐藏线索',
  体用准确: '主客强弱准',
  忽视旺衰: '漏看底气强弱',
  忽视体党用党: '漏看整体助力',
  外应吻合: '环境征兆准',
  类象精准: '特征描写准',
  象辞切事: '卦辞贴处境',
  时位精准: '进退节奏准',
  忽视当位承乘: '漏看位置隐患',
  断语含糊: '结论太虚',
  过于乐观: '低估了风险',
  过于悲观: '说得太吓人',
  流派不合: '方法不太搭',
  细节精准: '细节很贴合'
};

const DEFAULT_FEEDBACK_TAGS = [...new Set([
  ...FEEDBACK_TAGS_BY_MODE.liuyao,
  ...FEEDBACK_TAGS_BY_MODE.meihua,
  ...FEEDBACK_TAGS_BY_MODE.zhouyi
])];

const DEFAULT_AI_PRESETS = {
  contextWindows: [
    { id: '1m', label: '1M', tokens: 1048576, note: '超长上下文（DeepSeek / Gemini / GPT-4.1+ / Qwen-Long 等）' },
    { id: '512k', label: '512K', tokens: 524288, note: '长文档与全量历史验卦参考' },
    { id: '256k', label: '256K', tokens: 262144, note: '高容量主流旗舰档位' },
    { id: '128k', label: '128K', tokens: 131072, note: '标准现代主流档位（Kimi / GLM / 通义千问 等）' },
    { id: '64k', label: '64K', tokens: 65536, note: '轻量高速或中小型模型' },
    { id: '32k', label: '32K', tokens: 32768, note: '本地 Ollama / 紧凑窗口' }
  ],
  reasoningEfforts: [
    { id: 'auto', label: 'auto', note: '跟随服务商默认思考策略，不额外下发参数' },
    { id: 'off', label: 'off', note: '关闭深度思考直出结果（DeepSeek 下发 thinking.disabled，Gemini 用最低 128 预算）' },
    { id: 'low', label: 'low', note: '快速响应、简洁直断' },
    { id: 'medium', label: 'medium', note: '均衡推理；DeepSeek 按官方映射下发 high' },
    { id: 'high', label: 'high', note: '充分推演动变、飞伏与应期' },
    { id: 'max', label: 'max', note: '最深度思考（DeepSeek 原样透传；Gemini 用最高预算；其余 OpenAI 兼容端点降为 high）' }
  ]
};

const FALLBACK_PROVIDER_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-flash', recommendedModels: ['deepseek-flash', 'deepseek-v4-pro'], defaultContextWindow: 1048576, defaultReasoningEffort: 'auto' },
  { id: 'openai', name: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-5', recommendedModels: ['gpt-5', 'gpt-4.1', 'o4-mini'], defaultContextWindow: 1048576, defaultReasoningEffort: 'medium' },
  { id: 'gemini', name: 'Google Gemini', provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-2.5-pro', recommendedModels: ['gemini-2.5-pro', 'gemini-2.5-flash'], defaultContextWindow: 1048576, defaultReasoningEffort: 'medium' },
  { id: 'anthropic', name: 'Anthropic Claude', provider: 'anthropic', baseUrl: 'https://api.anthropic.com', defaultModel: 'claude-sonnet-4-5', recommendedModels: ['claude-sonnet-4-5', 'claude-opus-4-1'], defaultContextWindow: 1048576, defaultReasoningEffort: 'auto' },
  { id: 'qwen', name: '通义千问', provider: 'qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen3-max', recommendedModels: ['qwen3-max', 'qwen-long'], defaultContextWindow: 1048576, defaultReasoningEffort: 'auto' },
  { id: 'zhipu', name: '智谱 GLM', provider: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4.5', recommendedModels: ['glm-4.5', 'glm-4-plus'], defaultContextWindow: 131072, defaultReasoningEffort: 'auto' },
  { id: 'kimi', name: 'Kimi', provider: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'kimi-k2', recommendedModels: ['kimi-k2', 'moonshot-v1-128k'], defaultContextWindow: 262144, defaultReasoningEffort: 'auto' },
  { id: 'ollama', name: 'Ollama 本地', provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen3:14b', recommendedModels: ['qwen3:14b', 'deepseek-r1:14b'], defaultContextWindow: 65536, defaultReasoningEffort: 'auto' },
  { id: 'custom', name: '自定义兼容', provider: 'custom', baseUrl: 'http://127.0.0.1:8000/v1', defaultModel: 'custom-model', recommendedModels: [], defaultContextWindow: 1048576, defaultReasoningEffort: 'auto' }
];

const state = {
  meta: {
    categories: [],
    trigrams: [],
    hexagramsSummary: [],
    classics: [],
    feedbackTags: DEFAULT_FEEDBACK_TAGS,
    feedbackTagsByMode: FEEDBACK_TAGS_BY_MODE,
    feedbackTagGuide: FEEDBACK_TAG_GUIDE,
    customYongshenOptions: CUSTOM_YONGSHEN_OPTIONS,
    providerPresets: FALLBACK_PROVIDER_PRESETS,
    aiPresets: DEFAULT_AI_PRESETS,
    immutableLaws: []
  },
  aiStatus: {
    configured: false,
    provider: '',
    model: '',
    name: '',
    contextWindow: 1048576,
    reasoningEffort: 'auto'
  },
  aiDrawerOpen: false,
  aiConfigsLoaded: false,
  drawerSettleTimer: null,
  lastReadingHeaderKey: '',
  aiFormReasoning: 'auto',
  fetchedModels: [],
  fetchedModelsFilter: '',
  activeView: 'cast',
  workbenchTab: 'ai',
  strategyTab: 'optimize',
  activeStrategy: null,
  strategyVersions: [],
  optimizationRuns: [],
  strategyProposalFilter: {
    search: '',
    status: '',
    analyzerMode: '',
    onlyRollbackable: false
  },
  strategyProposalMeta: {
    total: 0,
    statusCounts: {}
  },
  aiConfigs: [],
  aiPolicy: {
    enabled: true,
    allowUserCustomAi: true,
    dailyLimitPerUser: 0
  },
  managedQuota: null,
  announcements: [],
  analytics: null,
  mode: 'liuyao',
  method: 'coins',
  category: 'auto',
  categoryMoreOpen: false,
  customCategoryName: '',
  customPrimaryYongshen: '世爻',
  subjectRole: 'self',
  illnessDuration: '',
  userTouchedSchool: false,
  userTouchedCalendar: false,
  stepLines: [],
  manualLines: [7, 8, 7, 8, 7, 8],
  currentChart: null,
  currentInterpretations: [],
  currentVerification: null,
  aiStreaming: false,
  aiAbortController: null,
  aiUserAborted: false,
  scriptureTab: 'ben',
  lockedHighlightLines: [],
  popoverPinned: false,
  libFilter: {
    query: '',
    palace: '全部',
    special: 'all',
    selectedNumber: null
  },
  ledgerFilter: {
    mode: '',
    outcome: '',
    search: ''
  },
  readings: [],
  readingsTotal: 0,
  selectedLedgerId: null,
  legacyDismissed: false,
  localClient: createLocalDataClient(),
  backendAvailable: false,
  runtimeMode: 'offline',
  appVersion: '',
  cloudServerUrl: '',
  clientServer: { editable: false, defaultServerUrl: '', serverUrl: '', customServerUrl: null, usesDefault: true },
  serverSettingsBusy: false,
  authSubmitting: false,
  supportsLocalHarnessInstall: false,
  storagePrefs: loadStoragePrefs(),
  serverSyncState: null,
  authMode: 'login',
  accountTab: 'overview',
  accountStats: null,
  accountInvitesData: null,
  authPolicy: null,
  invitePreview: null,
  pendingUrlInviteCode: '',
  accessPass: null,
  accessGateRequired: false,
  gateTab: 'login',
  profileAvatarDraft: null,
  profileAvatarDirty: false,
  accountDrawerOpen: false,
  accountDrawerSettleTimer: null,
  accountSessions: [],
  accountSecurityLogs: [],
  confirmModalOpen: false,
  confirmResolver: null,
  confirmReturnFocus: null,
  confirmInputConfig: null,
  connection: {
    online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
    serverHealthy: false,
    latencyMs: null,
    healthData: null,
    rateLimitUntil: 0,
    rateLimitTimer: null,
    healthTimer: null,
    autoSyncTimer: null,
    autoSyncPollTimer: null,
    lastFocusSyncAt: 0,
    autoSyncing: false
  },
  skillData: null,
  skillSelfcheckMap: {},
  mobileLibDetailOpen: false,
  mobileLedgerDetailOpen: false,
  sidebarCollapsed: false,
  desktopWindow: {
    available: false,
    pinned: false,
    maximized: false
  },
  admin: {
    tab: 'users',
    overview: null,
    settings: null,
    users: [],
    usersTotal: 0,
    userPage: 1,
    userPageSize: 24,
    reviews: [],
    reviewsPendingCount: 0,
    invites: [],
    invitesActiveCount: 0,
    invitesTotal: 0,
    invitesStatusCounts: {},
    editingInviteId: null,
    recentlyCreatedInvites: [],
    accessCodes: [],
    accessCodesActiveCount: 0,
    accessCodesTotal: 0,
    accessCodesStatusCounts: {},
    editingAccessCodeId: null,
    recentlyCreatedAccessCodes: [],
    expandedAccessCodeUsagesId: null,
    readings: [],
    readingsTotal: 0,
    optimizations: [],
    optimizationsTotal: 0,
    optimizationsStatusCounts: {},
    globalStrategy: null,
    decisionMode: 'sample',
    auditLogs: [],
    auditTotal: 0,
    auditPage: 1,
    auditPageSize: 50,
    optFilter: {
      search: '',
      status: '',
      targetScope: '',
      analyzerMode: '',
      onlyRollbackable: false
    },
    userFilter: {
      search: '',
      role: '',
      status: '',
      sortBy: 'role_created'
    },
    reviewFilter: {
      status: 'pending',
      search: ''
    },
    inviteFilter: {
      status: 'all',
      search: ''
    },
    accessCodesFilter: {
      status: 'all',
      search: ''
    },
    dataFilter: {
      userScope: 'all',
      mode: '',
      outcome: '',
      onlyVerified: false,
      search: ''
    },
    auditFilter: {
      action: '',
      status: '',
      search: ''
    },
    selectedUserIds: [],
    selectedReviewIds: [],
    selectedChartIds: [],
    selectedChartMeta: {},
    targetScope: 'global_default',
    expandedDetailUserId: null,
    userDetailCache: {},
    expandedVerifyChartKey: null,
    aiConfigs: [],
    aiPolicy: null,
    aiStats: null,
    aiFormReasoning: 'auto',
    aiFormScope: 'all_users',
    aiFormTargetUserIds: [],
    aiFetchedModels: [],
    aiFetchedModelsFilter: '',
    aiUserPickerSearch: '',
    announcements: [],
    announcementsTotal: 0,
    announcementsActiveCount: 0,
    announcementFilter: {
      status: 'all',
      search: ''
    }
  }
};

const strategyCtrl = createStrategyController({
  state,
  SCHOOL_CONFIG,
  TIMING_LABELS,
  POSITIVE_FEEDBACK_TAGS,
  ENUM_LABELS,
  isBrowserStorageMode,
  getStorageLabel,
  getActiveUser,
  escapeHtml,
  renderSafeMarkdown,
  formatStrategyParamVal,
  apiJson,
  showToast,
  openConfirmDialog,
  refreshHeaderStatus,
  syncCastDefaultsFromStrategy,
  renderAiConfigLists,
  loadAiConfigs,
  loadSkillHarnesses,
  switchView,
  switchStrategyTab,
  scheduleAutoSync
});

const adminCtrl = createAdminController({
  state,
  ADMIN_SCOPE_META,
  AUDIT_ACTION_META,
  REGISTRATION_POLICY_META,
  USER_STATUS_META,
  INVITE_STATUS_META,
  SCHOOL_CONFIG,
  TIMING_LABELS,
  OUTCOME_LABELS,
  POSITIVE_FEEDBACK_TAGS,
  REASONING_LABELS,
  DEFAULT_AI_PRESETS,
  FALLBACK_PROVIDER_PRESETS,
  isCurrentUserAdmin,
  getActiveUser,
  escapeHtml,
  renderSafeMarkdown,
  formatTokenShort,
  formatStrategyParamVal,
  buildVerifyFormHtml,
  buildInviteShareUrl,
  buildAccessCodeShareUrl,
  renderAvatarMarkup,
  copyTextToClipboard,
  apiJson,
  showToast,
  openConfirmDialog,
  showAppPrompt,
  notifyRateLimit,
  handleAuthExpiredSession,
  refreshHeaderStatus,
  syncCastDefaultsFromStrategy,
  loadAiConfigs,
  loadSiteAnnouncements
});

/**
 * 根据运行环境与登录态全自动判定数据存储路由：
 * 纯离线/APK 走本机浏览器存储；桌面软件版走本机数据库；
 * Web 服务未登录时静默走本机浏览器存储，登录后自动切换至服务端账号库。
 * @returns {boolean} true 表示读写走浏览器本地存储与离线引擎，false 表示走服务端或桌面本机数据库。
 */
export function isBrowserStorageMode() {
  if (!state.backendAvailable || window.__YIJING_PLATFORM__ === 'android-apk') return true;
  if (state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app') return false;
  return !state.storagePrefs.user && !state.accessPass;
}

/**
 * 获取当前生效存储位置的自然中文轻提示标签（不向终端用户暴露底层引擎名词）。
 * @returns {string} 存储位置标签。
 */
export function getStorageLabel() {
  if (isBrowserStorageMode()) {
    return state.storagePrefs.user && state.cloudServerUrl ? '本机暂存（云端同步）' : '本机暂存';
  }
  if (state.storagePrefs.user || state.serverSyncState?.connected) return '云端账号';
  if (state.accessPass) return '访问码访客';
  return '本机数据库';
}

/**
 * 转义 HTML 特殊字符，防止动态文本或 AI 输出注入不安全标签。
 * @param {*} raw - 任意待插值文本。
 * @returns {string} 转义后的安全字符串。
 */
export function escapeHtml(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * 将 Token 数值格式化为现代紧凑档位标签（如 1048576 → 1M、524288 → 512K、0 → 自动）。
 * @param {number|string|null|undefined} tokens - Token 上限数值。
 * @returns {string} 简洁可读的档位短标。
 */
export function formatTokenShort(tokens) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return '自动';
  if (n >= 1048576 && n % 1048576 === 0) return `${n / 1048576}M`;
  if (n >= 1000000) return `${(n / 1048576).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1024) return `${Math.round(n / 1024)}K`;
  return String(n);
}

/**
 * 将 AI 输出的 Markdown 文本经严格 HTML 转义后渲染为安全的结构化排版 HTML（支持标题、列表、引用、分割线与围栏代码块）。
 * @param {string} rawMarkdown - 原始 Markdown 字符串。
 * @returns {string} 安全转义并结构化后的 HTML 片段。
 */
/**
 * 校验用户设置的密码强度：至少 8 位，且同时包含字母和数字。
 * @param {string} password 明文密码
 * @returns {string} 错误提示；空串表示通过
 */
function validatePasswordStrength(password) {
  const value = String(password || '');
  if (value.length < 8 || !/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    return '密码至少 8 位，且需同时包含字母和数字';
  }
  return '';
}

/**
 * 将 AI 返回的 Markdown 渲染为受控 HTML：先整体转义，再处理行内样式、列表、引用与代码块。
 *
 * @param {string} rawMarkdown 原始 Markdown 文本
 * @returns {string} 可直接写入容器的安全 HTML
 */
export function renderSafeMarkdown(rawMarkdown) {
  const escaped = escapeHtml(rawMarkdown || '').replace(/\r\n?/g, '\n');
  const formatInline = (text) => text
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

  const lines = escaped.split('\n');
  const out = [];
  let listType = null;
  let quoteLines = [];
  let paraLines = [];
  let inCodeBlock = false;
  let codeLines = [];

  const flushParagraph = () => {
    if (!paraLines.length) return;
    out.push(`<p>${paraLines.map(formatInline).join('<br>')}</p>`);
    paraLines = [];
  };
  const flushList = () => {
    if (!listType) return;
    out.push(listType === 'ol' ? '</ol>' : '</ul>');
    listType = null;
  };
  const flushQuote = () => {
    if (!quoteLines.length) return;
    out.push(`<blockquote>${quoteLines.map(formatInline).join('<br>')}</blockquote>`);
    quoteLines = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      flushParagraph();
      flushList();
      flushQuote();
      if (inCodeBlock) {
        out.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
        codeLines = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      flushList();
      flushQuote();
      continue;
    }

    if (/^([-*_]){3,}$/.test(trimmed)) {
      flushParagraph();
      flushList();
      flushQuote();
      out.push('<hr>');
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      flushList();
      flushQuote();
      const level = headingMatch[1].length <= 2 ? 2 : headingMatch[1].length === 3 ? 3 : 4;
      out.push(`<h${level}>${formatInline(headingMatch[2])}</h${level}>`);
      continue;
    }

    const quoteMatch = trimmed.match(/^&gt;\s?(.*)$/);
    if (quoteMatch) {
      flushParagraph();
      flushList();
      quoteLines.push(quoteMatch[1]);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      flushParagraph();
      flushQuote();
      if (listType !== 'ul') {
        flushList();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${formatInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      flushParagraph();
      flushQuote();
      if (listType !== 'ol') {
        flushList();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${formatInline(olMatch[1])}</li>`);
      continue;
    }

    flushList();
    flushQuote();
    paraLines.push(trimmed);
  }

  if (inCodeBlock && codeLines.length) {
    out.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
  }
  flushParagraph();
  flushList();
  flushQuote();
  return out.join('');
}

/**
 * 在右下角显示轻量交互提示，数秒后自动消散。
 * @param {string} message - 提示正文。
 * @returns {void}
 */
export function showToast(message) {
  const container = document.getElementById('toast-container');
  const item = document.createElement('div');
  item.className = 'toast-item';
  item.textContent = message;
  container.appendChild(item);
  window.setTimeout(() => item.remove(), 3200);
}

/**
 * 复制文本至系统剪贴板（兼容无 Clipboard API 环境）并弹出轻提示。
 * @param {string} text - 待复制文本。
 * @param {string} [toastMsg='已复制到剪贴板'] - 复制成功提示文案。
 * @returns {Promise<void>}
 */
export async function copyTextToClipboard(text, toastMsg = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  if (toastMsg) showToast(toastMsg);
}

/**
 * 根据用户对象或头像值安全生成头像展示 HTML（支持 PNG/JPEG/WebP Data URL、8 枚国风预设印章或首字兜底）。
 * @param {object|string|null} userOrAvatar - 用户对象（含 avatarUrl/displayName/username）或直接传入 avatarUrl。
 * @param {string} [fallbackName='易'] - 未传用户名或头像为空时的文字印章兜底。
 * @returns {string} 可安全插入 DOM 的头像内部 HTML。
 */
export function renderAvatarMarkup(userOrAvatar, fallbackName = '易') {
  const avatarUrl = typeof userOrAvatar === 'string'
    ? userOrAvatar.trim()
    : String(userOrAvatar?.avatarUrl || '').trim();
  const displayName = userOrAvatar && typeof userOrAvatar === 'object'
    ? (userOrAvatar.displayName || userOrAvatar.username || fallbackName)
    : fallbackName;
  if (avatarUrl.startsWith('preset:')) {
    const presetId = avatarUrl.slice('preset:'.length);
    const preset = AVATAR_PRESETS.find((p) => p.id === presetId);
    if (preset) {
      return `<span class="avatar-preset-badge is-preset-${escapeHtml(preset.id)}">${escapeHtml(preset.symbol)}</span>`;
    }
  }
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(avatarUrl)) {
    return `<img class="avatar-img" src="${avatarUrl}" alt="${escapeHtml(displayName || '用户')}头像">`;
  }
  const initial = String(displayName || '易').trim().slice(0, 1).toUpperCase() || '易';
  return `<span class="avatar-initial">${escapeHtml(initial)}</span>`;
}

/**
 * 将本地上传的图片文件居中裁切为 160×160 正方形并压缩为不超过 155KB 的 Base64 Data URL。
 * @param {File} file - 用户选中的图片文件。
 * @returns {Promise<string>} 压缩后的 WebP 或 JPEG Base64 Data URL。
 */
export async function compressAvatarImageFile(file) {
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('请选择 PNG、JPEG 或 WebP 格式的图片文件');
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('原始图片不能超过 8MB');
  }
  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolveImg, rejectImg) => {
      const el = new Image();
      el.onload = () => resolveImg(el);
      el.onerror = () => rejectImg(new Error('无法解析所选图片文件'));
      el.src = objUrl;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const side = Math.max(1, Math.min(w, h));
    const sx = Math.floor((w - side) / 2);
    const sy = Math.floor((h - side) / 2);

    for (const dim of [160, 112]) {
      const canvas = document.createElement('canvas');
      canvas.width = dim;
      canvas.height = dim;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, sx, sy, side, side, 0, 0, dim, dim);
      let out = canvas.toDataURL('image/webp', 0.86);
      if (!out.startsWith('data:image/webp')) {
        out = canvas.toDataURL('image/jpeg', 0.82);
      }
      if (out.length <= 155000) return out;
      const low = canvas.toDataURL('image/jpeg', 0.65);
      if (low.length <= 155000) return low;
    }
    throw new Error('图片压缩后仍超出体积限制，请更换细节更简洁的图片');
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * 渲染个人资料表单顶部的头像实时预览、恢复默认按钮状态及 8 枚国风预设头像选择器。
 * @returns {void}
 */
export function renderProfileAvatarEditor() {
  const previewEl = document.getElementById('profile-avatar-preview');
  const presetsEl = document.getElementById('profile-avatar-presets');
  const resetBtn = document.getElementById('btn-profile-avatar-reset');
  if (!previewEl || !presetsEl) return;

  const activeUser = getActiveUser();
  const displayName = activeUser?.displayName || activeUser?.username || '易';
  const currentAvatar = state.profileAvatarDirty ? state.profileAvatarDraft : (activeUser?.avatarUrl || null);
  previewEl.innerHTML = renderAvatarMarkup(currentAvatar, displayName);
  if (resetBtn) resetBtn.disabled = !currentAvatar;

  presetsEl.innerHTML = AVATAR_PRESETS.map((p) => {
    const val = `preset:${p.id}`;
    const isSel = currentAvatar === val;
    return `<button type="button" class="avatar-preset-btn${isSel ? ' is-active' : ''}" data-avatar-preset="${escapeHtml(val)}" aria-pressed="${isSel ? 'true' : 'false'}" title="${escapeHtml(p.label)}">`
      + `<span class="avatar-preset-badge is-preset-${escapeHtml(p.id)}">${escapeHtml(p.symbol)}</span>`
      + `<span class="avatar-preset-name">${escapeHtml(p.label)}</span>`
      + `</button>`;
  }).join('');
}

/**
 * 构建完整邀请注册链接（基于当前站点源地址或预配置云端地址）。
 * @param {string} code - 邀请码字符串。
 * @returns {string} 含 `?invite=CODE` 的可分享链接。
 */
export function buildInviteShareUrl(code) {
  const base = state.cloudServerUrl || (window.location.origin && window.location.origin !== 'null' ? window.location.origin : '');
  const cleanCode = encodeURIComponent(String(code || '').trim());
  return base ? `${base.replace(/\/+$/, '')}/?invite=${cleanCode}` : `?invite=${cleanCode}`;
}

/**
 * 构建带 `?access=CODE` 的网站访问码直达链接（基于当前站点源地址或预配置云端地址）。
 * @param {string} code - 网站访问码字符串。
 * @returns {string} 含 `?access=CODE` 的可分享直达链接。
 */
export function buildAccessCodeShareUrl(code) {
  const base = state.cloudServerUrl || (window.location.origin && window.location.origin !== 'null' ? window.location.origin : '');
  const cleanCode = encodeURIComponent(String(code || '').trim());
  return base ? `${base.replace(/\/+$/, '')}/?access=${cleanCode}` : `?access=${cleanCode}`;
}

/**
 * 打开企业级宣纸/曜墨内置确认/输入对话框（支持 Esc 关闭、遮罩取消、常规青黛态与危险朱砂态及可选文本/密码输入）。
 * 未传 `input` 时返回 `Promise<boolean>`；传入 `input` 时返回 `Promise<{confirmed: boolean, value: string}>`。
 * @param {object} options - 确认弹窗配置。
 * @param {string} options.title - 弹窗标题。
 * @param {string} options.message - 主要提示内容。
 * @param {string} [options.detail=''] - 可选补充细节或不可逆警示说明。
 * @param {string} [options.confirmText='确认'] - 确认按钮文案。
 * @param {string} [options.cancelText='取消'] - 取消按钮文案。
 * @param {boolean} [options.danger=false] - true 时启用朱砂危险确认态并默认聚焦取消按钮。
 * @param {object|null} [options.input=null] - 可选输入框配置 `{label, placeholder, type, defaultValue, required, minLength}`。
/**
 * 触发客户端文件导出下载（在 Android WebView 下优先走原生 SAF `saveFile` 桥接）。
 * @param {string} filename - 下载文件名。
 * @param {string} mimeType - 文件 MIME 类型。
 * @param {string} content - 文本文件内容。
 * @returns {void}
 */
function saveTextFile(filename, mimeType, content) {
  if (typeof window !== 'undefined' && typeof window.YijingAndroid?.saveFile === 'function') {
    window.YijingAndroid.saveFile(filename, mimeType, content);
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * 打开应用内宣纸模态框，替代原生 confirm/alert/prompt。
 * @returns {Promise<boolean|{confirmed: boolean, value: string}>} 确认结果或含输入值的回执对象。
 */
export function openConfirmDialog({
  title = '确认操作',
  message = '',
  detail = '',
  confirmText = '确认',
  cancelText = '取消',
  danger = false,
  input = null
} = {}) {
  if (state.confirmModalOpen) closeConfirmDialog(false);
  state.confirmReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  state.confirmModalOpen = true;
  state.confirmInputConfig = input ? { ...input } : null;
  closeRulePopover();
  acquireDrawerScrollLock();

  const modal = document.getElementById('app-confirm-modal');
  const backdrop = document.getElementById('app-confirm-backdrop');
  const badgeEl = document.getElementById('confirm-modal-badge');
  const detailEl = document.getElementById('confirm-modal-detail');
  const inputWrap = document.getElementById('confirm-modal-input-wrap');
  const inputLabelEl = document.getElementById('confirm-modal-input-label');
  const inputEl = document.getElementById('confirm-modal-input');
  const inputErrEl = document.getElementById('confirm-modal-input-err');
  const okBtn = document.getElementById('btn-confirm-ok');
  const cancelBtn = document.getElementById('btn-confirm-cancel');

  modal.classList.toggle('is-danger', Boolean(danger));
  badgeEl.textContent = danger ? '慎' : '确';
  document.getElementById('confirm-modal-title').textContent = title;
  document.getElementById('confirm-modal-message').textContent = message;
  if (detail) {
    detailEl.textContent = detail;
    detailEl.classList.remove('is-hidden');
  } else {
    detailEl.textContent = '';
    detailEl.classList.add('is-hidden');
  }

  inputErrEl.textContent = '';
  inputErrEl.classList.add('is-hidden');
  if (input) {
    inputWrap.classList.remove('is-hidden');
    inputLabelEl.textContent = input.label || '请输入内容';
    inputEl.type = input.type || 'text';
    inputEl.placeholder = input.placeholder || '';
    inputEl.value = input.defaultValue || '';
  } else {
    inputWrap.classList.add('is-hidden');
    inputEl.value = '';
  }

  okBtn.textContent = confirmText;
  okBtn.className = danger ? 'btn-primary' : 'btn-secondary';
  cancelBtn.textContent = cancelText;

  backdrop.classList.remove('is-hidden');
  backdrop.setAttribute('aria-hidden', 'false');
  modal.classList.remove('is-hidden');
  modal.setAttribute('aria-hidden', 'false');
  if (input) inputEl.focus();
  else (danger ? cancelBtn : okBtn).focus();

  return new Promise((resolve) => {
    state.confirmResolver = resolve;
  });
}

/**
 * `openConfirmDialog` 兼容别名，提供统一的企业级确认弹窗入口。
 * @param {object} options - 弹窗配置项。
 * @returns {Promise<boolean|{confirmed: boolean, value: string}>} 确认结果。
 */
export function showAppConfirm(options) {
  return openConfirmDialog(options);
}

/**
 * 打开带输入框的企业级内置弹窗（替代浏览器原生输入弹窗，支持密码验证、驳回理由与重置密码）。
 * @param {object} options - 弹窗与输入配置项。
 * @returns {Promise<{confirmed: boolean, value: string}>} 确认状态与输入值。
 */
export function showAppPrompt(options = {}) {
  return openConfirmDialog({
    ...options,
    input: {
      label: '请输入',
      placeholder: '',
      type: 'text',
      defaultValue: '',
      required: false,
      ...(options.input || {})
    }
  });
}

/**
 * 关闭内置确认/输入对话框，释放滚动锁并将键盘焦点平滑归还至原触发控件。
 * @param {boolean} [confirmed=false] - 是否确认执行。
 * @returns {void}
 */
export function closeConfirmDialog(confirmed = false) {
  if (!state.confirmModalOpen) return;
  const inputCfg = state.confirmInputConfig;
  const inputEl = document.getElementById('confirm-modal-input');
  const inputErrEl = document.getElementById('confirm-modal-input-err');
  const rawVal = inputCfg ? inputEl.value : '';
  const finalVal = inputCfg?.type === 'password' ? rawVal : rawVal.trim();

  if (confirmed && inputCfg) {
    if (inputCfg.required && !finalVal) {
      inputErrEl.textContent = `请填写${inputCfg.label || '必填项'}`;
      inputErrEl.classList.remove('is-hidden');
      inputEl.focus();
      return;
    }
    if (inputCfg.minLength && finalVal.length < inputCfg.minLength) {
      inputErrEl.textContent = `长度至少为 ${inputCfg.minLength} 位`;
      inputErrEl.classList.remove('is-hidden');
      inputEl.focus();
      return;
    }
  }

  state.confirmModalOpen = false;
  state.confirmInputConfig = null;
  const modal = document.getElementById('app-confirm-modal');
  const backdrop = document.getElementById('app-confirm-backdrop');
  modal.classList.add('is-hidden');
  modal.setAttribute('aria-hidden', 'true');
  backdrop.classList.add('is-hidden');
  backdrop.setAttribute('aria-hidden', 'true');
  inputEl.value = '';
  releaseDrawerScrollLockIfIdle();

  const resolver = state.confirmResolver;
  state.confirmResolver = null;
  const returnEl = state.confirmReturnFocus;
  state.confirmReturnFocus = null;
  if (returnEl && returnEl.isConnected) returnEl.focus();
  if (resolver) {
    resolver(inputCfg ? { confirmed: Boolean(confirmed), value: confirmed ? finalVal : '' } : Boolean(confirmed));
  }
}

/**
 * 统一处理服务端限流（HTTP 429）响应，启动温和倒计时提示并同步侧栏状态。
 * @param {number} retryAfterSec - 服务端建议等待秒数。
 * @returns {string} 面向用户的温润限流提示文本。
 */
export function notifyRateLimit(retryAfterSec) {
  const sec = Math.max(1, Math.min(300, Number(retryAfterSec) || 10));
  state.connection.rateLimitUntil = Date.now() + sec * 1000;
  window.clearInterval(state.connection.rateLimitTimer);
  updateConnectionStatusUi();
  state.connection.rateLimitTimer = window.setInterval(() => {
    if (Date.now() >= state.connection.rateLimitUntil) {
      state.connection.rateLimitUntil = 0;
      window.clearInterval(state.connection.rateLimitTimer);
      state.connection.rateLimitTimer = null;
    }
    updateConnectionStatusUi();
  }, 1000);
  return `请求过于频繁，服务限流保护中，请于 ${sec} 秒后再试`;
}

/**
 * 清理 Service Worker 与浏览器 Cache Storage 中受登录门禁保护的数据文件缓存（登出或 401 时复用）。
 * @returns {void}
 */
export function clearProtectedSwCache() {
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
    navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_PROTECTED_CACHE' });
  }
  if (typeof window !== 'undefined' && window.caches) {
    window.caches.keys().then((keys) => {
      const origin = window.location.origin;
      const targets = [
        `${origin}/data/trigrams.json`,
        `${origin}/data/hexagrams.json`,
        `${origin}/data/ganzhi-rules.json`,
        `${origin}/data/yongshen-categories.json`
      ];
      return Promise.all(keys.filter((k) => k.startsWith('yijing-folio:')).map((k) => (
        window.caches.open(k).then((cache) => Promise.all(targets.map((url) => cache.delete(url))))
      )));
    }).catch(() => {});
  }
}

/**
 * 在检测到登录凭证失效（HTTP 401）时平滑回退至未登录态并完整保留本机记录。
 * @returns {void}
 */
export function handleAuthExpiredSession() {
  clearProtectedSwCache();
  if (!state.storagePrefs.token && !state.storagePrefs.user && !state.storagePrefs.accessPassToken) return;
  state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', accessPassToken: '', accessPassServer: '', lastSyncedAt: '', pendingSyncCount: 0 });
  state.accessPass = null;
  state.localClient = createLocalDataClient();
  state.accountStats = null;
  state.accountInvitesData = null;
  state.accountSessions = [];
  state.accountSecurityLogs = [];
  state.aiConfigsLoaded = false;
  state.profileAvatarDraft = null;
  state.profileAvatarDirty = false;
  adminCtrl.resetAdminRuntimeState();
  refreshAccountStatus();
  loadAiConfigs().catch(() => {});
  loadSiteAnnouncements().catch(() => {});
  showToast('登录凭证已失效，本机记录已妥善保留，请重新登录');
}

/**
 * 发起 JSON HTTP 请求并统一解析企业级状态码（401 平滑回退、429 温润限流倒计时、413 体积提示与网络断连感知）。
 * @param {string} url - 接口相对路径或完整 URL。
 * @param {object} [payload] - 若提供则序列化为 JSON 请求体。
 * @param {string} [method] - 显式 HTTP 方法（缺省时无 body 为 GET，有 body 为 POST）。
 * @param {object} [opts] - 可选跨源同步服务器与 Token 覆盖。
 * @returns {Promise<any>} 解析后的 JSON 响应对象。
 */
export async function apiJson(url, payload, method, opts = {}) {
  const requestSession = state.storagePrefs.token;
  const httpMethod = method || (payload === undefined ? 'GET' : 'POST');
  const headers = { Accept: 'application/json' };
  const isAbsolute = /^https?:\/\//i.test(url);
  const requestOrigin = new URL(url, window.location.href).origin;
  const accountOrigin = new URL(state.storagePrefs.accountServer || window.location.origin).origin;
  const authToken = opts.token !== undefined
    ? opts.token
    : (requestOrigin === accountOrigin && !state.serverSyncState?.connected ? state.storagePrefs.token : '');
  if (authToken && state.storagePrefs.accountServer
      && new URL(url, window.location.href).origin !== new URL(state.storagePrefs.accountServer).origin) {
    throw new Error('账号服务器与请求地址不一致，请检查云端地址后重试');
  }
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  } else if (opts.skipAccessPass !== true && state.storagePrefs.accessPassToken) {
    const passOrigin = new URL(state.storagePrefs.accessPassServer || window.location.origin).origin;
    if (requestOrigin === passOrigin) {
      headers['X-Access-Pass'] = state.storagePrefs.accessPassToken;
    }
  }
  const options = {
    method: httpMethod,
    headers,
    credentials: isAbsolute ? 'omit' : 'same-origin'
  };
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(payload);
  }

  let res;
  try {
    res = await fetch(url, options);
  } catch {
    state.connection.online = typeof navigator === 'undefined' ? false : navigator.onLine !== false;
    state.connection.serverHealthy = false;
    updateConnectionStatusUi();
    const netErr = new Error('当前无法连接服务端，已保留本机暂存能力');
    netErr.isNetworkError = true;
    throw netErr;
  }

  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : {};
  if (!res.ok) {
    if (res.status === 429) {
      const hdrSec = Number.parseInt(res.headers.get('retry-after') || '', 10);
      const waitSec = Number.isFinite(hdrSec) && hdrSec > 0 ? hdrSec : Number(data.retryAfterSec || 10);
      const msg = data.code === 'ACCOUNT_LOCKED' ? (data.error || notifyRateLimit(waitSec)) : notifyRateLimit(waitSec);
      const err = new Error(msg);
      err.status = 429;
      err.retryAfterSec = waitSec;
      if (data.code) err.code = data.code;
      throw err;
    }
    if (res.status === 413) {
      const err = new Error('提交内容超出服务端体积上限（2MB），请精简后再试');
      err.status = 413;
      throw err;
    }
    if (res.status === 401) {
      const isAuthEntry = /\/api\/auth\/(login|register|access-code\/redeem)/.test(url);
      if (data.code === 'LOGIN_REQUIRED' && !isAuthEntry && !opts.skipAuthReset) {
        clearProtectedSwCache();
        state.accessPass = null;
        state.storagePrefs = saveStoragePrefs({ accessPassToken: '', accessPassServer: '' });
        state.accessGateRequired = true;
        if (data.allowAccessCode !== undefined) {
          state.authPolicy = { ...(state.authPolicy || {}), requireLoginToAccess: true, allowAccessCode: Boolean(data.allowAccessCode) };
        }
        openSiteAccessGate({ message: data.error || '访问凭证已失效，请重新验证身份' });
      } else if (!isAuthEntry && !opts.skipAuthReset && state.storagePrefs.token === requestSession) {
        handleAuthExpiredSession();
      }
      const err = new Error(isAuthEntry ? (data.error || '验证失败，请核对后重试') : (data.error || '登录凭证已失效，请重新登录'));
      err.status = 401;
      if (data.code) err.code = data.code;
      throw err;
    }
    const err = new Error(data.error || `请求未能完成（HTTP ${res.status}）`);
    err.status = res.status;
    if (data.code) err.code = data.code;
    if (data.reviewNote) err.reviewNote = data.reviewNote;
    err.data = data;
    throw err;
  }
  if (!ct.includes('application/json')) throw new Error('服务端没有返回 JSON，请检查 API 地址与反向代理配置');
  return data;
}

/**
 * 在目标规则徽章附近弹出古籍原典注释卡片。
 * @param {HTMLElement} anchorEl - 触发的规则标签元素。
 * @param {string} ruleLabel - 规则名称。
 * @param {boolean} [pin=false] - 是否点击固定浮窗。
 * @returns {void}
 */
export function openRulePopover(anchorEl, ruleLabel, pin = false) {
  const doc = lookupRuleDoc(ruleLabel);
  const engineNote = anchorEl.dataset.classicNote || '';
  const popover = document.getElementById('rule-popover');
  state.popoverPinned = pin;

  document.getElementById('popover-title').textContent = doc.title;
  if (engineNote) {
    const colonIdx = engineNote.indexOf('：');
    if (colonIdx > 0 && engineNote.startsWith('《')) {
      document.getElementById('popover-source').textContent = `典籍出处：${engineNote.slice(0, colonIdx)}`;
      document.getElementById('popover-quote').textContent = `「${engineNote.slice(colonIdx + 1)}」`;
    } else {
      document.getElementById('popover-source').textContent = `典籍出处：${doc.source}`;
      document.getElementById('popover-quote').textContent = `「${engineNote}」`;
    }
    document.getElementById('popover-desc').textContent = doc.desc;
  } else {
    document.getElementById('popover-source').textContent = `典籍出处：${doc.source}`;
    document.getElementById('popover-quote').textContent = `「${doc.quote}」`;
    document.getElementById('popover-desc').textContent = doc.desc;
  }

  popover.classList.remove('is-hidden');
  const rect = anchorEl.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  const top = rect.bottom + 8 + popRect.height > window.innerHeight
    ? Math.max(12, rect.top - popRect.height - 8)
    : rect.bottom + 8;
  const left = Math.min(Math.max(12, rect.left), window.innerWidth - popRect.width - 12);
  popover.style.top = `${top}px`;
  popover.style.left = `${left}px`;
}

/**
 * 关闭古籍原典注释浮窗。
 * @returns {void}
 */
export function closeRulePopover() {
  state.popoverPinned = false;
  document.getElementById('rule-popover').classList.add('is-hidden');
}

/**
 * 判断当前用户是否被允许新增或编辑个人自定义 AI 配置（管理员始终允许）。
 * @returns {boolean} true 表示允许自配个人 AI。
 */
export function isUserCustomAiAllowed() {
  if (isCurrentUserAdmin()) return true;
  if (state.aiPolicy?.allowUserCustomAi === false) return false;
  if (state.aiStatus?.allowUserCustomAi === false) return false;
  return true;
}

/**
 * 渲染工作区顶部的全站系统公告横幅，自动过滤用户已关闭的同版本公告。
 * @returns {void}
 */
export function renderSiteAnnouncements() {
  const bar = document.getElementById('site-announcements-bar');
  if (!bar) return;
  let dismissed = {};
  try {
    dismissed = JSON.parse(localStorage.getItem(ANNOUNCEMENT_DISMISSED_KEY) || '{}') || {};
  } catch {
    dismissed = {};
  }

  const visible = (state.announcements || []).filter((ann) => {
    if (!ann || !ann.content) return false;
    if (ann.dismissible === false) return true;
    const verKey = `${ann.id}:${ann.updatedAt || ''}`;
    return !dismissed[verKey];
  });

  if (!visible.length) {
    bar.innerHTML = '';
    bar.classList.add('is-hidden');
    return;
  }

  bar.classList.remove('is-hidden');
  bar.innerHTML = visible.map((ann) => {
    const level = SITE_ANN_LEVEL_LABELS[ann.level] ? ann.level : 'info';
    const label = SITE_ANN_LEVEL_LABELS[level];
    const dismissKey = `${ann.id}:${ann.updatedAt || ''}`;
    return `<article class="site-ann-banner is-level-${escapeHtml(level)}${ann.pinned ? ' is-pinned' : ''}" data-ann-dismiss-key="${escapeHtml(dismissKey)}">`
      + `<div class="site-ann-main">`
      + `<span class="site-ann-badge">${ann.pinned ? '置顶 · ' : ''}${escapeHtml(label)}</span>`
      + `<div class="site-ann-copy">`
      + (ann.title ? `<strong class="site-ann-title">${escapeHtml(ann.title)}</strong>` : '')
      + `<span class="site-ann-text">${escapeHtml(ann.content)}</span>`
      + `</div>`
      + `</div>`
      + (ann.dismissible !== false
        ? `<button type="button" class="site-ann-close" data-dismiss-ann="${escapeHtml(dismissKey)}" aria-label="关闭此条公告" title="关闭此条公告">×</button>`
        : '')
      + `</article>`;
  }).join('');
}

/**
 * 从后端拉取当前用户可见的系统公告并刷新顶部横幅（离线模式静默返回空列表）。
 * @returns {Promise<void>}
 */
export async function loadSiteAnnouncements() {
  if (!state.backendAvailable) {
    state.announcements = [];
    renderSiteAnnouncements();
    return;
  }
  try {
    const res = await apiJson('/api/announcements', undefined, 'GET', { skipAuthReset: true });
    state.announcements = Array.isArray(res.items) ? res.items : [];
  } catch {
    state.announcements = [];
  }
  renderSiteAnnouncements();
}

/**
 * 同步顶栏精简 AI 状态胶囊、抽屉激活摘要、起卦页自动 AI 提示与工作台徽标。
 * @returns {void}
 */
export function refreshHeaderStatus() {
  const ai = state.aiStatus || {};
  const ctxShort = formatTokenShort(ai.contextWindow || 1048576);
  const reasoningLabel = REASONING_LABELS[ai.reasoningEffort || 'auto'] || 'auto';
  const ver = state.activeStrategy?.version || 1;
  const isManaged = Boolean(ai.isManaged || ai.source === 'managed');
  const quota = ai.managedQuota || state.managedQuota || null;
  const quotaTag = isManaged && quota && Number(quota.dailyLimit) > 0
    ? ` · 今日余 ${quota.remaining ?? 0}/${quota.dailyLimit} 次`
    : '';

  document.getElementById('masthead-ai-dot').classList.toggle('is-online', Boolean(ai.configured));
  document.getElementById('masthead-ai-label').textContent = ai.configured && ai.model
    ? (isManaged ? `${ai.model} · 托管` : `${ai.model} · ${ctxShort}`)
    : (isUserCustomAiAllowed() ? '配置 AI' : '托管未就绪');
  document.getElementById('masthead-strategy-badge').textContent = `v${ver}`;

  const drawerBadge = document.getElementById('ai-drawer-active-badge');
  drawerBadge.textContent = ai.configured
    ? `${isManaged ? '统一托管 · ' : ''}${ai.name || ai.provider} · ${ai.model} · ${ctxShort} · 思考:${reasoningLabel}${quotaTag}`
    : (isUserCustomAiAllowed()
      ? '当前未激活外部模型（可一键配置或改用本地策略推演）'
      : '当前由管理员统一托管 AI，暂未分配可用通道（可先使用本地策略推演）');

  const autoAiHint = document.getElementById('cast-auto-ai-hint');
  autoAiHint.textContent = ai.configured
    ? (isManaged
      ? `统一托管 ${ai.name || ai.model}（${ctxShort} / 思考:${reasoningLabel}${quotaTag}）已就绪，免配置开箱即用`
      : `当前模型 ${ai.model}（${ctxShort} / 思考:${reasoningLabel}）已就绪，排盘后自动流式直解`)
    : (isUserCustomAiAllowed()
      ? '未配外部 AI 时可点顶栏「配置 AI」，或自动采用本地策略推演'
      : '管理员暂未分配托管通道，将自动采用本地策略推演');

  updateCastStrategyHint();
  if (state.currentChart) {
    const stratVer = state.currentChart.strategy?.version || ver;
    const headerKey = `${state.currentChart.chartId}|${stratVer}|${Boolean(ai.configured)}|${isManaged}|${ai.model || ''}|${ctxShort}|${reasoningLabel}|${quotaTag}|${isUserCustomAiAllowed()}`;
    if (headerKey !== state.lastReadingHeaderKey) {
      renderAiReadingPanel();
    }
  }
  if (document.getElementById('settings-ai-summary')) renderSettingsView();
}

/**
 * 解析当前生效的起卦分类 ID（当处于自动识别模式时，根据占问文本确定性分类结果返回）。
 * @returns {string} 占问分类 ID。
 */
function resolveEffectiveCastCategory() {
  if (state.category !== 'auto') return state.category;
  const q = document.getElementById('question-input')?.value?.trim() || '';
  if (!q) return 'general';
  const cls = classifyQuestionOffline(q);
  return (cls.confidence === 'high' || cls.confidence === 'medium') ? cls.categoryId : 'general';
}

/**
 * 根据当前激活策略的占类流派推荐，在「诚心起卦」页渲染非强制策略提示条。
 * @returns {void}
 */
export function updateCastStrategyHint() {
  const hintEl = document.getElementById('cast-strategy-hint');
  if (!hintEl) return;
  const effectiveCat = resolveEffectiveCastCategory();
  const preferredMap = state.activeStrategy?.config?.castingStrategy?.categoryPreferredMode;
  const recommendedMode = preferredMap ? preferredMap[effectiveCat] : null;

  if (!recommendedMode || !SCHOOL_CONFIG[recommendedMode]) {
    hintEl.classList.add('is-hidden');
    hintEl.innerHTML = '';
    return;
  }

  const catObj = state.meta.categories.find((c) => c.id === effectiveCat);
  const catLabel = catObj ? catObj.name : (effectiveCat === 'custom' ? '其他/自定义' : (effectiveCat === 'general' ? '综合占问' : effectiveCat));
  const schoolName = SCHOOL_CONFIG[recommendedMode].name;
  const ver = state.activeStrategy.version || 1;

  hintEl.classList.remove('is-hidden');
  if (state.mode === recommendedMode) {
    hintEl.innerHTML = `<span><strong>策略 v${ver} 推荐：</strong>「${escapeHtml(catLabel)}」优先契合<strong>${escapeHtml(schoolName)}</strong>（已匹配）。</span>`;
  } else {
    hintEl.innerHTML =
      `<span><strong>策略 v${ver} 推荐：</strong>历史验卦显示「${escapeHtml(catLabel)}」更契合<strong>${escapeHtml(schoolName)}</strong>。</span>`
      + `<button type="button" class="btn-outline btn-xs" data-apply-rec-mode="${escapeHtml(recommendedMode)}">切换至${escapeHtml(SCHOOL_CONFIG[recommendedMode].shortName)}</button>`;
  }
}

/**
 * 渲染起卦页占问分类首行高频芯片、非首行已选置顶芯片与可折叠全量分类面板。
 * @returns {void}
 */
export function renderCategoryGrid() {
  const grid = document.getElementById('category-grid');
  if (!grid) return;
  const categories = state.meta.categories || [];
  const fullCategoryChips = [
    { id: 'auto', name: '自动识别' },
    ...categories,
    { id: 'general', name: '综合占问' },
    { id: 'custom', name: '其他/自定义' }
  ];
  if (!fullCategoryChips.some((c) => c.id === state.category)) {
    state.category = 'auto';
  }
  const chipMap = new Map(fullCategoryChips.map((c) => [c.id, c]));
  const primaryItems = PRIMARY_CATEGORY_IDS.map((id) => chipMap.get(id)).filter(Boolean);
  const pinnedItem = !PRIMARY_CATEGORY_IDS.includes(state.category) ? chipMap.get(state.category) : null;
  const isExpanded = Boolean(state.categoryMoreOpen);

  const primaryChipsHtml = primaryItems
    .map((c) => `<button type="button" class="cat-chip${c.id === state.category ? ' is-active' : ''}" data-cat="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button>`)
    .join('');
  const pinnedChipHtml = pinnedItem
    ? `<button type="button" class="cat-chip cat-chip-pinned is-active" data-cat="${escapeHtml(pinnedItem.id)}">${escapeHtml(pinnedItem.name)}</button>`
    : '';
  const moreBtnHtml = `<button type="button" id="btn-category-more" class="cat-more-btn" aria-expanded="${isExpanded ? 'true' : 'false'}" aria-controls="category-more-panel">${isExpanded ? '收起 ▴' : '更多占类 ▾'}</button>`;

  const groupedIds = new Set(CATEGORY_PANEL_GROUPS.flatMap((g) => g.ids));
  const uncategorizedItems = fullCategoryChips.filter((c) => !groupedIds.has(c.id));
  const groupsHtml = CATEGORY_PANEL_GROUPS.map((group, idx) => {
    const items = group.ids.map((id) => chipMap.get(id)).filter(Boolean);
    if (idx === CATEGORY_PANEL_GROUPS.length - 1 && uncategorizedItems.length) {
      items.push(...uncategorizedItems);
    }
    if (!items.length) return '';
    const chipsHtml = items
      .map((c) => `<button type="button" class="cat-chip${c.id === state.category ? ' is-active' : ''}" data-cat="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button>`)
      .join('');
    return `<div class="category-group"><div class="category-group-title">${escapeHtml(group.title)}</div><div class="category-group-chips">${chipsHtml}</div></div>`;
  }).join('');

  grid.innerHTML =
    `<div class="category-primary-row">${primaryChipsHtml}${pinnedChipHtml}${moreBtnHtml}</div>`
    + `<div id="category-more-panel" class="category-more-panel${isExpanded ? '' : ' is-hidden'}" role="region" aria-label="全部占问分类">${groupsHtml}</div>`;
}

/**
 * 根据当前占问文本、占类选择与流派，实时刷新确定性分类提示条、一事一问清晰度提醒、自定义用神区与六爻代占/病程区。
 * @returns {void}
 */
export function updateCastInquiryHelpers() {
  const q = document.getElementById('question-input')?.value?.trim() || '';
  const clsBar = document.getElementById('cast-classify-bar');
  const customPanel = document.getElementById('cast-custom-panel');
  const liuyaoCtx = document.getElementById('cast-liuyao-context');
  const illnessWrap = document.getElementById('cast-illness-wrap');

  const cls = q ? classifyQuestionOffline(q) : null;
  const clarity = q ? inspectQuestionClarityOffline(q) : null;
  const effectiveCat = resolveEffectiveCastCategory();

  if (customPanel) customPanel.classList.toggle('is-hidden', state.category !== 'custom');
  if (liuyaoCtx) {
    liuyaoCtx.classList.toggle('is-hidden', state.mode !== 'liuyao');
    liuyaoCtx.classList.toggle('is-subtle', state.subjectRole === 'self' && effectiveCat !== 'health');
  }
  if (illnessWrap) illnessWrap.classList.toggle('is-hidden', !(state.mode === 'liuyao' && effectiveCat === 'health'));

  if (!clsBar) return;
  const parts = [];

  if (q && cls && state.category === 'auto') {
    const confMap = { high: '高置信', medium: '中置信', low: '未明确归类' };
    const confLabel = confMap[cls.confidence] || cls.confidence;
    const candBtns = (cls.candidates || [])
      .filter((c) => c.id !== cls.categoryId)
      .slice(0, 2)
      .map((c) => `<button type="button" class="classify-candidate-btn" data-apply-cat="${escapeHtml(c.id)}">改选：${escapeHtml(c.name)}</button>`)
      .join('');
    const fallbackBtn = cls.confidence === 'low'
      ? '<button type="button" class="classify-candidate-btn" data-apply-cat="custom">自定义事项与用神</button>'
      : `<button type="button" class="classify-candidate-btn" data-apply-cat="${escapeHtml(cls.categoryId)}">锁定此分类</button>`;
    parts.push(
      '<div class="classify-row">'
      + `<span class="classify-badge is-${escapeHtml(cls.confidence)}">自动识别：${escapeHtml(cls.categoryName)}（${escapeHtml(confLabel)}）</span>`
      + `${fallbackBtn}${candBtns}`
      + '</div>'
    );
  }

  if (state.mode === 'liuyao' && effectiveCat === 'relationship') {
    parts.push(
      '<div class="classify-row classify-tip-row">'
      + '<span>六爻占感情：若需按性别精细取用，可选</span>'
      + '<button type="button" class="classify-candidate-btn" data-apply-cat="marriage_male">男占（妻财为用）</button>'
      + '<button type="button" class="classify-candidate-btn" data-apply-cat="marriage_female">女占（官鬼为用）</button>'
      + '</div>'
    );
  }

  if (clarity && clarity.needsClarification) {
    parts.push(
      '<div class="classify-warn-list">'
      + clarity.reasons.map((r) => `<div class="classify-warn-item">提示：${escapeHtml(r)}</div>`).join('')
      + '</div>'
    );
  }

  if (parts.length > 0) {
    clsBar.classList.remove('is-hidden');
    clsBar.innerHTML = parts.join('');
  } else {
    clsBar.classList.add('is-hidden');
    clsBar.innerHTML = '';
  }
}

/**
 * 将当前激活策略中的起卦倾向（默认流派、各流派默认起卦法、真太阳时与子时换日口径）同步到「诚心起卦」面板。
 * @param {object} [options] - 同步选项。
 * @param {boolean} [options.applyMode=false] - true 时若用户未手动切换过流派则一并应用默认流派与起卦法。
 * @returns {void}
 */
export function syncCastDefaultsFromStrategy({ applyMode = false } = {}) {
  const cs = state.activeStrategy?.config?.castingStrategy;
  if (!cs) {
    updateCastStrategyHint();
    return;
  }

  if (!state.userTouchedCalendar) {
    const tstEl = document.getElementById('cal-use-tst');
    if (tstEl) tstEl.checked = Boolean(cs.defaultUseTrueSolarTime);
    const targetRadio = document.querySelector(`input[name="dayBoundary"][value="${cs.defaultDayBoundary || 'zi_23'}"]`);
    if (targetRadio) targetRadio.checked = true;
    updateCalendarSummary();
  }

  if ((applyMode || !state.userTouchedSchool) && cs.defaultMode && SCHOOL_CONFIG[cs.defaultMode]) {
    const nextMode = cs.defaultMode;
    const preferredMethod = cs.defaultMethodByMode?.[nextMode];
    if (preferredMethod && SCHOOL_CONFIG[nextMode].methods.some((m) => m.id === preferredMethod)) {
      state.method = preferredMethod;
    }
    selectSchool(nextMode);
  } else {
    updateCastStrategyHint();
  }

  const qInput = document.getElementById('question-input');
  if (qInput) {
    qInput.placeholder = cs.requireQuestionClarification
      ? '请具体写明所问一事、时间范围与关键背景（策略已开启占问清晰度提示）'
      : '请简明写下所问一事（例：今年秋季跳槽换岗，事业发展与际遇如何？）';
  }
}

/**
 * 判断当前登录用户是否为活跃系统管理员。
 * @returns {boolean} true 表示具备服务端管理后台访问权限。
 */
export function isCurrentUserAdmin() {
  const remoteUser = state.serverSyncState?.connected ? state.serverSyncState.user : null;
  const activeUser = state.storagePrefs.user || remoteUser;
  return Boolean(state.backendAvailable && activeUser && activeUser.role === 'admin' && activeUser.status !== 'disabled');
}

/**
 * 获取当前已登录用户对象（兼顾同源 Web 会话与桌面关联云端会话）。
 * @returns {object|null} 当前活跃用户信息或 null。
 */
export function getActiveUser() {
  const remoteUser = state.serverSyncState?.connected ? state.serverSyncState.user : null;
  return state.storagePrefs.user || remoteUser || null;
}

/**
 * 将策略参数值格式化为易读中文文本（复用于策略演进与管理后台 Diff 对照表）。
 * @param {*} val - 策略字段值。
 * @returns {string} 格式化后的展示字符串。
 */
export function formatStrategyParamVal(val) {
  if (val === null || val === undefined) return '无';
  if (typeof val === 'boolean') return val ? '开启' : '关闭';
  if (typeof val === 'string') return ENUM_LABELS[val] || val;
  if (Array.isArray(val)) {
    if (!val.length) return '空';
    return val.map((item) => (typeof item === 'object' && item.rule ? `[${item.scope}] ${item.rule}` : String(item))).join('；');
  }
  return JSON.stringify(val);
}

/**
 * 根据实时网络态、`/api/health` 探针结果、限流倒计时与待同步条数更新设置状态徽标、侧栏胶囊和用户中心同步状态。
 * @returns {void}
 */
export function updateConnectionStatusUi() {
  const cardEl = document.getElementById('sidebar-status-card');
  const dotEl = document.getElementById('sidebar-status-dot');
  const textEl = document.getElementById('sidebar-status-text');
  const liveBadgeEl = document.getElementById('account-live-sync-badge');
  const liveDotEl = document.getElementById('account-live-sync-dot');
  const liveTextEl = document.getElementById('account-live-sync-text');
  const settingsRuntimeLabel = document.getElementById('settings-runtime-label');
  const isProbing = state.connection.online && state.connection.latencyMs === null;
  if (settingsRuntimeLabel) {
    settingsRuntimeLabel.textContent = state.connection.serverHealthy ? '在线' : (isProbing ? '检测中' : '离线');
    settingsRuntimeLabel.classList.toggle('tone-good', state.connection.serverHealthy);
    settingsRuntimeLabel.classList.toggle('tone-warn', isProbing);
    settingsRuntimeLabel.classList.toggle('tone-danger', !state.connection.serverHealthy && !isProbing);
    settingsRuntimeLabel.classList.toggle('tone-info', false);
  }
  const settingsAboutBody = document.getElementById('settings-about-body');
  if (settingsAboutBody) {
    const aboutInfo = resolveClientRuntimeDisplay({
      platform: window.__YIJING_PLATFORM__,
      runtimeMode: state.runtimeMode,
      backendAvailable: state.backendAvailable,
      serverHealthy: state.connection.serverHealthy,
      probing: isProbing,
      cloudServerUrl: state.cloudServerUrl,
      syncConnected: Boolean(state.serverSyncState?.connected),
      appVersion: state.appVersion,
      serverVersion: state.meta?.serverVersion || '',
      healthData: state.connection.healthData
    });
    settingsAboutBody.innerHTML = `<div class="settings-kv"><span>版本</span><strong>${escapeHtml(aboutInfo.versionText)}</strong></div>`
      + `<div class="settings-kv"><span>运行模式</span><strong>${escapeHtml(aboutInfo.modeLabel)}</strong></div>`
      + (aboutInfo.serverUrl
        ? `<div class="settings-kv"><span>当前服务器</span><strong>${escapeHtml(aboutInfo.serverUrl)}</strong></div>`
        : '');
  }
  if (!cardEl || !dotEl || !textEl) return;

  const conn = state.connection;
  const activeUser = getActiveUser();
  const pending = Math.max(0, Number(state.storagePrefs.pendingSyncCount || 0));
  const rateRemSec = conn.rateLimitUntil > Date.now()
    ? Math.max(1, Math.ceil((conn.rateLimitUntil - Date.now()) / 1000))
    : 0;
  const msText = conn.latencyMs ? ` · ${conn.latencyMs} ms` : '';

  let dotCls = 'status-dot is-offline';
  let label = '本机暂存就绪';
  let liveLabel = '本机暂存模式';
  let warnBox = false;

  if (rateRemSec > 0) {
    dotCls = 'status-dot is-warn';
    label = `限流保护 · ${rateRemSec}s`;
    liveLabel = `限流保护中 · ${rateRemSec}s`;
    warnBox = true;
  } else if (conn.autoSyncing) {
    dotCls = 'status-dot is-checking';
    label = '后台自动同步中…';
    liveLabel = '后台自动同步中…';
  } else if (!conn.online || (state.backendAvailable && !conn.serverHealthy && conn.latencyMs !== null)) {
    dotCls = pending > 0 || activeUser ? 'status-dot is-warn' : 'status-dot is-offline';
    warnBox = pending > 0 || Boolean(activeUser);
    label = pending > 0
      ? `离线暂存 ${pending} 条 · 联网自动恢复`
      : (activeUser ? '离线暂存 · 联网自动恢复' : '本机暂存就绪');
    liveLabel = label;
  } else if (conn.serverHealthy) {
    if (pending > 0 && activeUser) {
      dotCls = 'status-dot is-warn';
      warnBox = true;
      label = `离线暂存 ${pending} 条 · 自动恢复中`;
      liveLabel = `待补传 ${pending} 条 · 联网自动同步`;
    } else if (activeUser || state.serverSyncState?.connected) {
      dotCls = 'status-dot is-online';
      const prefix = state.serverSyncState?.connected ? '云端自动同步中' : '云端实时同步中';
      label = `${prefix}${msText}`;
      liveLabel = `${prefix}${msText}`;
    } else {
      dotCls = 'status-dot is-online';
      label = `${state.runtimeMode === 'desktop' ? '本机服务就绪' : '本机暂存就绪'}${msText}`;
      liveLabel = label;
    }
  } else {
    dotCls = pending > 0 ? 'status-dot is-warn' : 'status-dot is-offline';
    warnBox = pending > 0;
    label = pending > 0 ? `离线暂存 ${pending} 条 · 联网自动恢复` : '本机暂存就绪';
    liveLabel = activeUser ? (state.backendAvailable ? '连接探测中…' : '离线暂存 · 联网自动恢复') : label;
  }

  dotEl.className = dotCls;
  textEl.textContent = label;
  cardEl.classList.toggle('is-warn-state', warnBox);
  const protoVer = conn.healthData?.protocolVersion ? ` · 协议 v${conn.healthData.protocolVersion}` : '';
  const vaultTip = conn.healthData?.db?.encryptedVault ? ' · AES-256-GCM 密钥加密已启用' : '';
  cardEl.title = `${label}${protoVer}${vaultTip}（点击探测服务连接状态）`;

  if (liveDotEl && liveTextEl && liveBadgeEl) {
    liveDotEl.className = dotCls;
    liveTextEl.textContent = liveLabel;
    liveBadgeEl.classList.toggle('is-warn', warnBox);
  }
}

/**
 * 静默执行后台无感同步（支持桌面端/本地 SQLite 连接远端账号 `/api/sync/run` 与 Web 离线暂存补传 `syncWithAccountServer`）。
 * @param {string} [reason='auto'] - 触发来源标识（如 mutation / focus / online / poll）。
 * @param {object} [options] - 同步选项。
 * @param {boolean} [options.toastOnSuccess=false] - 恢复同步完成时是否弹出轻提示。
 * @returns {Promise<{ok: boolean, pushed: number, pulled: number}>} 静默同步结果。
 */
export async function executeSilentAutoSync(reason = 'auto', { toastOnSuccess = false } = {}) {
  const activeUser = getActiveUser();
  if (!activeUser || state.serverSettingsBusy || state.connection.autoSyncing || !state.connection.online) {
    return { ok: false, pushed: 0, pulled: 0 };
  }
  if (state.connection.rateLimitUntil > Date.now()) {
    return { ok: false, pushed: 0, pulled: 0 };
  }

  const isDesktopRemote = Boolean(state.backendAvailable && state.serverSyncState?.connected);
  const pending = Math.max(0, Number(state.storagePrefs.pendingSyncCount || 0));
  const isOfflineCloud = Boolean(!state.backendAvailable && state.cloudServerUrl && state.storagePrefs.token);
  const needsWebCatchup = Boolean(state.backendAvailable && !isDesktopRemote && state.storagePrefs.token && pending > 0);
  if (!isDesktopRemote && !isOfflineCloud && !needsWebCatchup) {
    return { ok: true, pushed: 0, pulled: 0 };
  }

  const syncSession = state.storagePrefs.token;
  state.connection.autoSyncing = true;
  updateConnectionStatusUi();
  try {
    let stats = { pushed: 0, pulled: 0 };
    if (isDesktopRemote) {
      const syncRes = await apiJson('/api/sync/run', {});
      const syncedAt = syncRes.serverTime || new Date().toISOString();
      stats = syncRes.stats || stats;
      state.serverSyncState = { ...state.serverSyncState, lastSyncedAt: syncedAt };
      state.storagePrefs = saveStoragePrefs({ lastSyncedAt: syncedAt, pendingSyncCount: 0 });
    } else if (state.storagePrefs.token) {
      const syncStartedLocalIso = new Date().toISOString();
      const base = state.backendAvailable ? '' : state.cloudServerUrl;
      const token = state.storagePrefs.token;
      const res = await syncWithAccountServer({
        localClient: state.localClient,
        serverUrl: base,
        token: state.storagePrefs.token,
        since: state.storagePrefs.lastLocalSyncedAt || '',
        pullSince: state.storagePrefs.lastSyncedAt,
        persistApiKeys: isBrowserStorageMode(),
        keyBackfill: !state.storagePrefs.keyBackfillDone,
        aiConfigsSince: state.storagePrefs.aiConfigsSyncedAt,
        maxRetries: 3
      });
      stats = res.stats || stats;
      if (state.storagePrefs.token === token) {
        state.storagePrefs = saveStoragePrefs({
          lastSyncedAt: res.serverTime,
          lastLocalSyncedAt: syncStartedLocalIso,
          pendingSyncCount: 0,
          keyBackfillDone: true,
          aiConfigsSyncedAt: res.aiConfigsSyncedAt || state.storagePrefs.aiConfigsSyncedAt
        });
      }
    }

    if (state.storagePrefs.token === syncSession && (isDesktopRemote || isOfflineCloud)) {
      state.activeStrategy = isDesktopRemote
        ? (await apiJson('/api/strategy/current')).strategy
        : await state.localClient.getActiveStrategy();
      syncCastDefaultsFromStrategy({ applyMode: false });
      refreshHeaderStatus();
      if (state.activeView === 'strategy') await strategyCtrl.loadStrategyCenter();
    }
    if (toastOnSuccess && (stats.pushed > 0 || stats.pulled > 0 || reason === 'recover')) {
      showToast('网络恢复，离线暂存数据已自动同步至云端');
    }
    if ((stats.pulled > 0 || stats.pushed > 0) && state.activeView === 'ledger') {
      await loadLedgerReadings();
    }
    return { ok: true, pushed: stats.pushed || 0, pulled: stats.pulled || 0 };
  } catch (err) {
    if (err.status === 401 && state.storagePrefs.token === syncSession) handleAuthExpiredSession();
    else if (err.status === 429) notifyRateLimit(err.retryAfterSec || 10);
    return { ok: false, pushed: 0, pulled: 0 };
  } finally {
    state.connection.autoSyncing = false;
    updateConnectionStatusUi();
  }
}

/**
 * 防抖后台自动同步调度器（默认 1200ms）：数据变更后自动静默同步，彻底告别手动「立即同步」按钮。
 * @param {string} [reason='mutation'] - 触发原因标识。
 * @param {number} [delayMs=1200] - 防抖延迟毫秒数。
 * @returns {void}
 */
export function scheduleAutoSync(reason = 'mutation', delayMs = 1200) {
  const activeUser = getActiveUser();
  if (!activeUser) return;
  const isDesktopRemote = Boolean(state.backendAvailable && state.serverSyncState?.connected);
  const isOfflineCloud = Boolean(!state.backendAvailable && state.cloudServerUrl && state.storagePrefs.token);
  const hasPending = Number(state.storagePrefs.pendingSyncCount || 0) > 0;
  if (!isDesktopRemote && !isOfflineCloud && !hasPending) return;

  window.clearTimeout(state.connection.autoSyncTimer);
  state.connection.autoSyncTimer = window.setTimeout(() => {
    state.connection.autoSyncTimer = null;
    executeSilentAutoSync(reason);
  }, delayMs);
}

/**
 * 探测 `/api/health` 延迟与健康态；网络恢复且存在待同步暂存记录或桌面端连接云端时自动静默补传。
 * @param {object} [options] - 探针选项。
 * @param {boolean} [options.silent=true] - 为 false 时在探测后向用户弹出明确状态提示。
 * @param {boolean} [options.autoSyncOnRecover=false] - 探测连通且已登录时是否自动触发同步恢复。
 * @returns {Promise<{ok: boolean, latencyMs: number}>} 探测结果摘要。
 */
export async function runHealthProbe({ silent = true, autoSyncOnRecover = false } = {}) {
  const prevHealthy = state.connection.serverHealthy;
  const onlineHint = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  state.connection.online = onlineHint;

  const isAndroidApk = window.__YIJING_PLATFORM__ === 'android-apk';
  const canReachServer = state.backendAvailable || Boolean(state.cloudServerUrl) || (!isAndroidApk && /^https?:$/i.test(window.location.protocol));
  if (!canReachServer) {
    state.connection.serverHealthy = false;
    state.connection.latencyMs = 0;
    state.connection.healthData = null;
    updateConnectionStatusUi();
    if (!silent) showToast('当前为纯单机离线本机暂存模式');
    return { ok: false, latencyMs: 0 };
  }

  // Android WebView may report navigator.onLine=false despite successful requests to its configured server.
  const base = state.backendAvailable ? '' : state.cloudServerUrl;
  const res = await probeServerHealth(base);
  state.connection.online = onlineHint || res.ok;
  state.connection.serverHealthy = res.ok;
  state.connection.latencyMs = res.ok ? res.latencyMs : 0;
  let recoveredSameOrigin = false;
  if (res.ok && res.data) {
    state.connection.healthData = res.data;
    if (!state.backendAvailable && !base) {
      state.backendAvailable = true;
      recoveredSameOrigin = true;
      if (res.data.runtimeMode) state.runtimeMode = res.data.runtimeMode;
      if (res.data.version && state.meta) state.meta.serverVersion = res.data.version;
    }
  } else {
    state.connection.healthData = null;
  }
  updateConnectionStatusUi();
  if (recoveredSameOrigin) {
    refreshAccountStatus();
    loadAiConfigs().catch(() => {});
  }

  const activeUser = getActiveUser();
  const hasPending = Number(state.storagePrefs.pendingSyncCount || 0) > 0;
  const shouldRecoverSync = Boolean(
    res.ok
    && activeUser
    && !state.connection.autoSyncing
    && (hasPending || (autoSyncOnRecover && (!prevHealthy || state.serverSyncState?.connected)))
  );

  if (shouldRecoverSync) {
    await executeSilentAutoSync('recover', { toastOnSuccess: hasPending || !prevHealthy });
  } else if (!silent) {
    showToast(res.ok
      ? `服务健康在线（延迟 ${res.latencyMs} ms）`
      : '服务端暂不可达，已自动保持本机暂存模式');
  }

  return { ok: res.ok, latencyMs: res.latencyMs };
}

/**
 * 同步顶栏右上角登录/用户中心按钮、管理后台导航显隐、侧栏状态与用户中心身份卡及资料表单。
 * @returns {void}
 */
export function refreshAccountStatus() {
  const prefs = state.storagePrefs;
  const isDesktop = state.backendAvailable && (state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app');
  const activeUser = getActiveUser();
  const isAdmin = isCurrentUserAdmin();

  const btn = document.getElementById('btn-account-status');
  const iconEl = document.getElementById('masthead-account-icon');
  const avatarEl = document.getElementById('masthead-account-avatar');
  const dot = document.getElementById('masthead-account-dot');
  const label = document.getElementById('masthead-account-label');
  if (activeUser) {
    const displayName = activeUser.displayName || activeUser.username || '易友';
    btn.classList.add('is-logged-in');
    btn.title = '账号中心';
    btn.setAttribute('aria-label', `账号中心：${displayName}`);
    iconEl?.classList.add('is-hidden');
    if (avatarEl) {
      avatarEl.innerHTML = renderAvatarMarkup(activeUser, displayName);
      avatarEl.classList.remove('is-hidden');
    }
    dot.classList.add('is-hidden');
    label.textContent = displayName;
  } else if (state.accessPass) {
    btn.classList.add('is-logged-in');
    btn.title = `访问码访客 · ${state.accessPass.code}`;
    btn.setAttribute('aria-label', `访问码访客：${state.accessPass.code}`);
    iconEl?.classList.remove('is-hidden');
    avatarEl?.classList.add('is-hidden');
    dot.classList.remove('is-hidden');
    label.textContent = '访问码访客';
  } else {
    btn.classList.remove('is-logged-in');
    btn.title = '登录 / 注册';
    btn.setAttribute('aria-label', '账号登录');
    iconEl?.classList.remove('is-hidden');
    avatarEl?.classList.add('is-hidden');
    dot.classList.add('is-hidden');
    label.textContent = '登录';
  }

  document.getElementById('nav-admin-btn').classList.toggle('is-hidden', !isAdmin);
  document.getElementById('mobile-nav-admin-btn').classList.toggle('is-hidden', !isAdmin);
  document.getElementById('mobile-tabbar').classList.toggle('has-admin', isAdmin);
  document.getElementById('account-role-badge').classList.toggle('is-hidden', !isAdmin);
  document.getElementById('btn-account-goto-admin').classList.toggle('is-hidden', !isAdmin);

  updateConnectionStatusUi();

  const ledgerBadge = document.getElementById('ledger-storage-badge');
  if (ledgerBadge) ledgerBadge.textContent = getStorageLabel();

  document.getElementById('account-drawer-title').textContent = activeUser ? '用户中心' : (state.accessPass ? '访客通行 / 登录' : '登录 / 注册');
  document.getElementById('account-drawer-sub').textContent = activeUser
    ? (isAdmin ? '当前为系统管理员账号 · 全站治理与无感云端同步已就绪' : '已登录云端账号 · 所有卦录、验卦与策略无感自动同步')
    : (state.accessPass
      ? `正在凭访问码「${state.accessPass.code}」访问受控空间，也可随时登录正式账号`
      : (isDesktop
        ? '未登录时记录自动保存于本机数据库，登录后自动无感同步至云端'
        : '未登录时记录自动保存于本机浏览器，登录后自动无感同步至云端'));

  const accessPassCard = document.getElementById('account-access-pass-card');
  if (accessPassCard) {
    const showPass = !activeUser && Boolean(state.accessPass);
    accessPassCard.classList.toggle('is-hidden', !showPass);
    if (showPass) {
      document.getElementById('account-access-pass-code').textContent = state.accessPass.code || '—';
      const remainText = state.accessPass.remainingUses === null || state.accessPass.remainingUses === undefined
        ? '剩余次数：不限'
        : `剩余次数：${state.accessPass.remainingUses} / ${state.accessPass.maxUses} 次`;
      document.getElementById('account-access-pass-uses').textContent = remainText;
      const expText = state.accessPass.expiresAt
        ? `有效期至：${String(state.accessPass.expiresAt).slice(0, 16).replace('T', ' ')}`
        : '有效期：长期有效';
      document.getElementById('account-access-pass-expires').textContent = expText;
    }
  }

  const guestPanel = document.getElementById('account-guest-panel');
  const userPanel = document.getElementById('account-user-panel');
  guestPanel.classList.toggle('is-hidden', Boolean(activeUser));
  userPanel.classList.toggle('is-hidden', !activeUser);

  if (activeUser) {
    const displayName = activeUser.displayName || activeUser.username || '易友';
    const drawerAvatarEl = document.getElementById('account-avatar');
    if (drawerAvatarEl) drawerAvatarEl.innerHTML = renderAvatarMarkup(activeUser, displayName);
    document.getElementById('account-user-name').textContent = displayName;
    document.getElementById('account-user-meta').textContent = `@${activeUser.username || ''}${activeUser.email ? ` · ${activeUser.email}` : ''}`;
    const bioPreviewEl = document.getElementById('account-user-bio-preview');
    if (bioPreviewEl) {
      const bioText = String(activeUser.bio || '').trim();
      bioPreviewEl.textContent = bioText;
      bioPreviewEl.classList.toggle('is-hidden', !bioText);
    }
    document.getElementById('profile-display-name').value = displayName;
    document.getElementById('profile-email').value = activeUser.email || '';
    document.getElementById('profile-bio').value = activeUser.bio || '';
    if (!state.profileAvatarDirty) {
      state.profileAvatarDraft = activeUser.avatarUrl || null;
    }
    renderProfileAvatarEditor();
    renderAccountOverviewPanel();
  }

  if (!isAdmin && state.activeView === 'admin') {
    adminCtrl.resetAdminRuntimeState();
    switchView('cast');
  }
}

/**
 * 切换 FlClash 风格左侧导航栏的展开与收起状态，并记住偏好至浏览器本地存储。
 * @param {boolean} collapsed - true 为紧凑图标栏（68px），false 为展开图文栏（216px）。
 * @param {boolean} [persist=true] - 是否写入 localStorage 持久化。
 * @returns {void}
 */
export function applySidebarCollapsed(collapsed, persist = true) {
  state.sidebarCollapsed = Boolean(collapsed);
  document.getElementById('app-shell').classList.toggle('is-sidebar-collapsed', state.sidebarCollapsed);
  const toggleBtn = document.getElementById('btn-sidebar-toggle');
  toggleBtn.setAttribute('aria-expanded', String(!state.sidebarCollapsed));
  toggleBtn.title = state.sidebarCollapsed ? '展开侧栏' : '收起侧栏';
  document.querySelectorAll('[data-sidebar-choice]').forEach((btn) => {
    const active = (btn.dataset.sidebarChoice === 'collapsed') === state.sidebarCollapsed;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  if (persist) {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, state.sidebarCollapsed ? '1' : '0');
    } catch {
      // 隐私浏览模式下忽略持久化写入
    }
  }
}

/**
 * 调用 Tauri 2 原生 IPC 命令（同时兼容 `window.__TAURI__.core.invoke` 与 `window.__TAURI_INTERNALS__.invoke`）。
 * @param {string} command - 注册在 Rust 侧的 Tauri 命令名。
 * @param {object} [args={}] - 命令参数对象。
 * @returns {Promise<any>} IPC 调用返回值；非 Tauri 环境返回 undefined。
 */
export async function invokeTauriCommand(command, args = {}) {
  const invokeFn = window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke;
  if (typeof invokeFn !== 'function') return undefined;
  return invokeFn(command, args);
}

/**
 * 同步 Tauri 2 无边框窗口右上角置顶与最大化按钮的图标与无障碍状态。
 * @returns {void}
 */
export function syncDesktopWindowButtons() {
  const pinBtn = document.getElementById('btn-win-pin');
  pinBtn.classList.toggle('is-pinned', state.desktopWindow.pinned);
  pinBtn.setAttribute('aria-pressed', String(state.desktopWindow.pinned));
  pinBtn.title = state.desktopWindow.pinned ? '取消窗口置顶' : '窗口置顶';

  const maxBtn = document.getElementById('btn-win-max');
  maxBtn.title = state.desktopWindow.maximized ? '还原窗口' : '最大化';
  document.getElementById('icon-win-max').classList.toggle('is-hidden', state.desktopWindow.maximized);
  document.getElementById('icon-win-restore').classList.toggle('is-hidden', !state.desktopWindow.maximized);
}

/**
 * 检测 Tauri 2 无边框桌面运行时，按需显示 4 键原生窗口控制组并绑定拖动与窗口命令。
 * @returns {Promise<void>}
 */
export async function initDesktopWindowControls() {
  const isFramelessDesktop = Boolean(
    window.__YIJING_DESKTOP__?.frameless
    || window.__TAURI_INTERNALS__
    || window.__TAURI__?.core?.invoke
  );
  state.desktopWindow.available = isFramelessDesktop;
  const controlsEl = document.getElementById('desktop-window-controls');
  controlsEl.classList.toggle('is-hidden', !isFramelessDesktop);
  if (!isFramelessDesktop) return;

  try {
    const winState = await invokeTauriCommand('desktop_window_state');
    if (winState && typeof winState === 'object') {
      state.desktopWindow.maximized = Boolean(winState.maximized);
      state.desktopWindow.pinned = Boolean(winState.alwaysOnTop);
      syncDesktopWindowButtons();
    }
  } catch {
    // 忽略启动早期状态查询异常
  }

  document.getElementById('btn-win-pin').addEventListener('click', async () => {
    try {
      const pinned = await invokeTauriCommand('desktop_window_toggle_pin');
      state.desktopWindow.pinned = typeof pinned === 'boolean' ? pinned : !state.desktopWindow.pinned;
      syncDesktopWindowButtons();
    } catch (err) {
      showToast(`切换窗口置顶失败：${err.message}`);
    }
  });

  document.getElementById('btn-win-min').addEventListener('click', async () => {
    try {
      await invokeTauriCommand('desktop_window_minimize');
    } catch (err) {
      showToast(`最小化窗口失败：${err.message}`);
    }
  });

  document.getElementById('btn-win-max').addEventListener('click', async () => {
    try {
      const maximized = await invokeTauriCommand('desktop_window_toggle_maximize');
      state.desktopWindow.maximized = typeof maximized === 'boolean' ? maximized : !state.desktopWindow.maximized;
      syncDesktopWindowButtons();
    } catch (err) {
      showToast(`切换窗口最大化失败：${err.message}`);
    }
  });

  document.getElementById('btn-win-close').addEventListener('click', async () => {
    try {
      await invokeTauriCommand('desktop_window_close');
    } catch (err) {
      showToast(`关闭窗口失败：${err.message}`);
    }
  });

  const dragHandler = (evt) => {
    if (evt.button !== 0 || evt.detail > 1) return;
    if (evt.target.closest('button, a, input, select, textarea, [data-no-drag]')) return;
    invokeTauriCommand('desktop_window_start_drag').catch(() => {});
  };
  const dblClickHandler = async (evt) => {
    if (evt.target.closest('button, a, input, select, textarea, [data-no-drag]')) return;
    try {
      const maximized = await invokeTauriCommand('desktop_window_toggle_maximize');
      if (typeof maximized === 'boolean') {
        state.desktopWindow.maximized = maximized;
        syncDesktopWindowButtons();
      }
    } catch {
      // 忽略双击最大化异常
    }
  };
  document.getElementById('app-topbar').addEventListener('mousedown', dragHandler);
  document.getElementById('app-topbar').addEventListener('dblclick', dblClickHandler);
  document.querySelector('#app-sidebar .sidebar-head').addEventListener('mousedown', dragHandler);
}

/**
 * 同步切换桌面侧栏导航、顶栏主副标题与手机端底部固定导航栏的高亮状态，并按需刷新对应视图数据。
 * @param {'cast'|'workbench'|'library'|'ledger'|'strategy'|'admin'} viewId - 目标主视图标识。
 * @param {string} [subTab] - 进入策略或管理视图时可选直达的子页签。
 * @returns {void}
 */
export function switchView(viewId, subTab) {
  let nextView = viewId;
  if (nextView === 'admin' && !isCurrentUserAdmin()) {
    showToast('仅活跃系统管理员可访问管理后台');
    nextView = 'cast';
  }

  state.activeView = nextView;
  document.querySelectorAll('.nav-tab, .mobile-tab-btn').forEach((btn) => {
    const active = btn.dataset.view === nextView;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.view-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.id === `view-${nextView}`);
  });

  const meta = VIEW_META[nextView] || VIEW_META.cast;
  document.getElementById('topbar-view-title').textContent = meta.title;
  document.getElementById('topbar-view-sub').textContent = meta.sub;
  closeRulePopover();

  if (window.innerWidth <= 768) {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  if (nextView === 'ledger') {
    state.mobileLedgerDetailOpen = false;
    document.getElementById('ledger-master-detail').classList.remove('is-mobile-detail-open');
    checkLegacyLocalLedger();
    loadLedgerReadings();
  } else if (nextView === 'library') {
    state.mobileLibDetailOpen = false;
    document.getElementById('library-layout').classList.remove('is-mobile-detail-open');
  } else if (nextView === 'strategy') {
    if (subTab) switchStrategyTab(subTab);
    strategyCtrl.loadStrategyCenter();
  } else if (nextView === 'settings') {
    refreshAccountStatus();
    renderClientServerSettings();
    renderSettingsView();
  } else if (nextView === 'admin') {
    if (subTab) adminCtrl.switchAdminTab(subTab, false);
    adminCtrl.loadAdminDashboard();
  }
}

/**
 * 切换排盘工作台右侧四大清爽子页签（AI 宗师直解 / 规则证据链 / 周易原典 / 快捷验卦）。
 * @param {'ai'|'rules'|'scriptures'|'verify'} tabId - 目标子页签标识。
 * @returns {void}
 */
export function switchWorkbenchTab(tabId) {
  state.workbenchTab = tabId;
  document.querySelectorAll('[data-wb-tab]').forEach((btn) => {
    const active = btn.dataset.wbTab === tabId;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.wb-tab-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.id === `wb-panel-${tabId}`);
  });
}

/**
 * 切换策略演进中心五大子页签（验卦洞察与提案 / 手动微调 / 策略版本与铁律 / AI 模型档案 / Skill 安装）。
 * @param {'optimize'|'tune'|'versions'|'models'|'skill'} tabId - 目标子页签标识。
 * @returns {void}
 */
export function switchStrategyTab(tabId) {
  if (tabId === 'skill' && !state.supportsLocalHarnessInstall) tabId = 'optimize';
  state.strategyTab = tabId;
  document.querySelectorAll('[data-strategy-tab]').forEach((btn) => {
    const active = btn.dataset.strategyTab === tabId;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.strategy-tab-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.id === `strategy-panel-${tabId}`);
  });
  if (tabId === 'tune') {
    strategyCtrl.syncManualEditorFromActive(false);
  } else if (tabId === 'skill') {
    loadSkillHarnesses();
  }
}

/* ==========================================================================
   现代化 AI 快捷配置抽屉（服务商预设、在线拉取模型、1M/512K 上下文、思考深度）
   ========================================================================== */

/**
 * 渲染抽屉内现代化 AI 参数预设芯片（上下文窗口、思考深度）及服务商预设条。
 * @returns {void}
 */
export function renderModernAiControls() {
  const presets = (state.meta.providerPresets || FALLBACK_PROVIDER_PRESETS)
    .filter((p) => (p.id || p.provider) !== 'local-rule');
  const aiPresets = state.meta.aiPresets || DEFAULT_AI_PRESETS;
  const ctxList = aiPresets.contextWindows || DEFAULT_AI_PRESETS.contextWindows;
  const reasonList = aiPresets.reasoningEfforts || DEFAULT_AI_PRESETS.reasoningEfforts;

  const presetButtonsHtml = presets.map((p) => (
    `<button type="button" class="preset-chip" data-preset-id="${escapeHtml(p.id || p.provider)}">${escapeHtml(p.label || p.name || p.id)}</button>`
  )).join('');

  document.getElementById('ai-preset-bar').innerHTML = presetButtonsHtml;
  document.getElementById('strategy-ai-preset-bar').innerHTML = presetButtonsHtml;

  document.getElementById('ai-ctx-presets').innerHTML = ctxList.map((item) => (
    `<button type="button" class="param-chip" data-ctx-tokens="${item.tokens}" title="${escapeHtml(item.note || '')}">${escapeHtml(item.label)}</button>`
  )).join('');

  document.getElementById('ai-reasoning-presets').innerHTML = reasonList.map((item) => (
    `<button type="button" class="param-chip is-text-chip" data-reasoning="${escapeHtml(item.id)}" title="${escapeHtml(item.note || '')}">${escapeHtml(item.label)}</button>`
  )).join('');

  syncAiParamChips();
}

/**
 * 根据当前表单的上下文窗口、思考深度、服务商与模型值，同步全部预设芯片高亮与说明文案。
 * @returns {void}
 */
export function syncAiParamChips() {
  const ctxVal = Number.parseInt(document.getElementById('ai-cfg-context-window').value, 10) || 1048576;
  const reasoning = state.aiFormReasoning || 'auto';
  const providerVal = document.getElementById('ai-cfg-provider').value;
  const modelVal = document.getElementById('ai-cfg-model').value.trim();

  document.getElementById('ai-ctx-badge').textContent = formatTokenShort(ctxVal);
  document.querySelectorAll('#ai-ctx-presets [data-ctx-tokens]').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.ctxTokens) === ctxVal);
  });

  const ctxNoteEl = document.getElementById('ai-ctx-note');
  if (ctxVal >= 262144) {
    ctxNoteEl.textContent = `大上下文档位（${formatTokenShort(ctxVal)}）：自动纳入最多 24 轮同盘追问与 8 条同类历史验卦参考。`;
  } else if (ctxVal >= 131072) {
    ctxNoteEl.textContent = `标准主流档位（${formatTokenShort(ctxVal)}）：保留最多 12 轮同盘追问与 5 条同类历史验卦参考。`;
  } else {
    ctxNoteEl.textContent = `紧凑档位（${formatTokenShort(ctxVal)}）：精炼保留 6 轮同盘追问与 3 条同类验卦摘要，兼顾轻量速度。`;
  }

  const reasonPresets = state.meta.aiPresets?.reasoningEfforts || DEFAULT_AI_PRESETS.reasoningEfforts;
  const reasonObj = reasonPresets.find((r) => r.id === reasoning);
  document.getElementById('ai-reasoning-badge').textContent = reasonObj ? reasonObj.label : (REASONING_LABELS[reasoning] || 'auto');
  document.getElementById('ai-reasoning-note').textContent = reasonObj?.note || '遵循模型默认推理策略；不兼容该字段的上游接口将自动优雅降级。';
  document.querySelectorAll('#ai-reasoning-presets [data-reasoning]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.reasoning === reasoning);
  });

  document.querySelectorAll('#ai-preset-bar [data-preset-id]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.presetId === providerVal);
  });

  const preset = (state.meta.providerPresets || FALLBACK_PROVIDER_PRESETS)
    .find((p) => (p.id || p.provider) === providerVal);
  const recModels = Array.isArray(preset?.recommendedModels) ? preset.recommendedModels : [];
  const recEl = document.getElementById('ai-recommended-models');
  const recKey = `${providerVal}|${recModels.join(',')}`;
  if (recEl.dataset.recKey !== recKey) {
    recEl.dataset.recKey = recKey;
    recEl.innerHTML = recModels.length
      ? `<span class="scenario-prefix">推荐模型：</span>`
        + recModels.map((m) => (
          `<button type="button" class="model-chip${m === modelVal ? ' is-active' : ''}" data-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`
        )).join('')
      : '';
  } else {
    recEl.querySelectorAll('[data-pick-model]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.pickModel === modelVal);
    });
  }

  document.querySelectorAll('#ai-fetched-models-list [data-pick-model]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.pickModel === modelVal);
  });
}

/**
 * 渲染已拉取的在线模型可筛选芯片列表。
 * @returns {void}
 */
export function renderFetchedModelsList() {
  const panel = document.getElementById('ai-fetched-models-panel');
  if (!state.fetchedModels.length) {
    panel.classList.add('is-hidden');
    return;
  }
  panel.classList.remove('is-hidden');
  const q = state.fetchedModelsFilter.trim().toLowerCase();
  const filtered = q
    ? state.fetchedModels.filter((m) => m.toLowerCase().includes(q))
    : state.fetchedModels;
  const currentModel = document.getElementById('ai-cfg-model').value.trim();

  document.getElementById('ai-fetched-models-count').textContent = `${filtered.length} / ${state.fetchedModels.length} 个`;
  document.getElementById('ai-fetched-models-list').innerHTML = filtered.length
    ? filtered.map((m) => (
      `<button type="button" class="model-chip${m === currentModel ? ' is-active' : ''}" data-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`
    )).join('')
    : '<span class="box-hint">无匹配模型名称</span>';
}

/**
 * 根据服务商预设一键填充 AI 配置表单（地址、默认模型、上下文窗口、思考深度）。
 * @param {string} presetId - 服务商预设 ID。
 * @returns {void}
 */
export function applyProviderPresetToForm(presetId) {
  const preset = (state.meta.providerPresets || FALLBACK_PROVIDER_PRESETS)
    .find((p) => (p.id || p.provider) === presetId);
  if (!preset) return;

  const displayName = preset.label || preset.name || presetId;
  document.getElementById('ai-cfg-id').value = '';
  document.getElementById('ai-form-heading').textContent = `新增配置 · ${displayName}`;
  document.getElementById('ai-cfg-name').value = `${displayName} 主力`;
  document.getElementById('ai-cfg-provider').value = preset.provider || preset.id;
  document.getElementById('ai-cfg-baseurl').value = preset.baseUrl || '';
  document.getElementById('ai-cfg-model').value = preset.defaultModel || preset.model || '';
  document.getElementById('ai-cfg-context-window').value = String(preset.defaultContextWindow ?? 1048576);
  state.aiFormReasoning = preset.defaultReasoningEffort || 'auto';

  const keyInput = document.getElementById('ai-cfg-apikey');
  keyInput.value = '';
  keyInput.placeholder = preset.id === 'ollama' ? '本地 Ollama 可留空' : '请输入 API Key';
  document.getElementById('ai-cfg-active').checked = true;
  document.getElementById('ai-test-result').classList.add('is-hidden');

  state.fetchedModels = [];
  state.fetchedModelsFilter = '';
  document.getElementById('ai-fetched-models-filter').value = '';
  renderFetchedModelsList();
  syncAiParamChips();
}

/**
 * 将既有 AI 模型档案回填至抽屉表单以便编辑或测试。
 * @param {object} cfg - 已保存的 AI 配置对象。
 * @returns {void}
 */
export function populateAiFormFromConfig(cfg) {
  document.getElementById('ai-cfg-id').value = String(cfg.id);
  document.getElementById('ai-form-heading').textContent = `编辑配置 · ${cfg.name}`;
  document.getElementById('ai-cfg-name').value = cfg.name || '';
  document.getElementById('ai-cfg-provider').value = cfg.provider || 'custom';
  document.getElementById('ai-cfg-baseurl').value = cfg.baseUrl || '';
  const keyInput = document.getElementById('ai-cfg-apikey');
  keyInput.value = '';
  keyInput.placeholder = cfg.apiKey
    ? `已存密钥：${cfg.apiKey}（留空则保留原密钥）`
    : '留空保留原密钥';
  document.getElementById('ai-cfg-model').value = cfg.model || '';
  document.getElementById('ai-cfg-context-window').value = String(cfg.contextWindow ?? 1048576);
  state.aiFormReasoning = cfg.reasoningEffort || 'auto';
  document.getElementById('ai-cfg-active').checked = Boolean(cfg.isActive);
  document.getElementById('ai-test-result').classList.add('is-hidden');

  state.fetchedModels = [];
  state.fetchedModelsFilter = '';
  document.getElementById('ai-fetched-models-filter').value = '';
  renderFetchedModelsList();
  syncAiParamChips();
}

/**
 * 重置抽屉 AI 表单为全新空白状态（默认 1M 上下文 / 自动思考）。
 * @returns {void}
 */
export function resetAiConfigForm() {
  document.getElementById('ai-config-form').reset();
  document.getElementById('ai-cfg-id').value = '';
  document.getElementById('ai-cfg-context-window').value = '1048576';
  state.aiFormReasoning = 'auto';
  document.getElementById('ai-cfg-active').checked = true;
  document.getElementById('ai-cfg-apikey').placeholder = 'sk-...';
  document.getElementById('ai-form-heading').textContent = '新增 / 编辑 AI 模型配置';
  document.getElementById('ai-test-result').classList.add('is-hidden');
  state.fetchedModels = [];
  state.fetchedModelsFilter = '';
  document.getElementById('ai-fetched-models-filter').value = '';
  renderFetchedModelsList();
  syncAiParamChips();
}

/**
 * 同步渲染抽屉内与策略页「AI 模型档案」子页签中的托管通道与个人 AI 配置列表。
 * @returns {void}
 */
export function renderAiConfigLists() {
  const drawerList = document.getElementById('ai-drawer-configs-list');
  const strategyList = document.getElementById('strategy-ai-configs-list');
  const allowCustom = isUserCustomAiAllowed();
  const quota = state.managedQuota || state.aiStatus?.managedQuota || null;
  const managedItems = state.aiConfigs.filter((c) => Boolean(c.isManaged || c.isGlobal));
  const personalItems = state.aiConfigs.filter((c) => !c.isManaged && !c.isGlobal);

  const policyLines = [];
  if (!allowCustom) {
    policyLines.push('管理员已启用「强制统一托管」模式：个人模型新增与切换已锁定，请直接使用管理员下发的 AI 服务。');
  } else if (managedItems.length) {
    policyLines.push('管理员已提供统一托管 AI 通道，无需自行填写 API Key 即可开箱即用；也可按需切换为个人模型。');
  }
  if (quota && Number(quota.dailyLimit) > 0) {
    policyLines.push(`今日托管调用配额：已用 ${quota.usedToday ?? 0} / ${quota.dailyLimit} 次（剩余 ${quota.remaining ?? 0} 次，北京时间每日 00:00 重置）。`);
  }
  const policyText = policyLines.join(' ');
  const drawerPolicyEl = document.getElementById('ai-drawer-policy-notice');
  const strategyPolicyEl = document.getElementById('strategy-ai-policy-notice');
  if (drawerPolicyEl) {
    drawerPolicyEl.textContent = policyText;
    drawerPolicyEl.classList.toggle('is-hidden', !policyText);
  }
  if (strategyPolicyEl) {
    strategyPolicyEl.textContent = policyText;
    strategyPolicyEl.classList.toggle('is-hidden', !policyText);
  }

  document.getElementById('ai-config-form')?.classList.toggle('is-hidden', !allowCustom);
  document.getElementById('btn-ai-new-profile')?.classList.toggle('is-hidden', !allowCustom);
  document.getElementById('ai-custom-disabled-notice')?.classList.toggle('is-hidden', allowCustom);
  document.getElementById('btn-strategy-add-ai')?.classList.toggle('is-hidden', !allowCustom);
  document.getElementById('strategy-ai-preset-wrap')?.classList.toggle('is-hidden', !allowCustom);

  const snapshot = JSON.stringify({ configs: state.aiConfigs, allowCustom, quota });
  if (drawerList.dataset.snapshot === snapshot && drawerList.childElementCount > 0 && strategyList.childElementCount > 0) {
    return;
  }
  drawerList.dataset.snapshot = snapshot;

  if (!state.aiConfigs.length) {
    drawerList.innerHTML = allowCustom
      ? '<div class="ai-empty-hint">暂无已存档案，点击下方服务商预设即可快速配置。</div>'
      : '<div class="ai-empty-hint">管理员暂未开放可用的统一托管通道，请稍后再试或先使用本地策略推演。</div>';
    strategyList.innerHTML = allowCustom
      ? '<div class="ai-empty-hint">尚未保存外部 AI 配置。点击上方常用服务商预设或「新增 AI 模型配置」，在侧滑抽屉中一键配置 1M/512K 上下文、在线拉取模型与思考深度。</div>'
      : '<div class="ai-empty-hint">当前由管理员统一托管 AI 服务，暂未分配可用通道。</div>';
    return;
  }

  const renderDrawerItem = (cfg) => {
    const isManaged = Boolean(cfg.isManaged || cfg.isGlobal);
    const ctxShort = formatTokenShort(cfg.contextWindow ?? 1048576);
    const reasonLbl = REASONING_LABELS[cfg.reasoningEffort || 'auto'] || 'auto';
    return `<div class="drawer-cfg-item${cfg.isActive ? ' is-active-cfg' : ''}${isManaged ? ' is-managed-cfg' : ''}" data-cfg-id="${escapeHtml(cfg.id)}" data-cfg-remote="${cfg.remoteManaged ? '1' : '0'}">`
      + `<div class="drawer-cfg-info">`
      + `<div class="drawer-cfg-title">`
      + `<span>${escapeHtml(cfg.name)}</span>`
      + (isManaged ? '<span class="rule-tag tone-info">统一托管</span>' : '')
      + (isManaged && cfg.managedScopeLabel ? `<span class="cat-pill">${escapeHtml(cfg.managedScopeLabel)}</span>` : '')
      + (isManaged && cfg.remoteManaged ? '<span class="rule-tag tone-ochre">远端托管</span>' : '')
      + (cfg.isActive ? '<span class="verify-status-pill is-accurate">使用中</span>' : '')
      + `</div>`
      + `<div class="drawer-cfg-sub">${escapeHtml(cfg.provider)} · ${escapeHtml(cfg.model)} · ${ctxShort} · 思考:${reasonLbl}</div>`
      + (isManaged && cfg.description ? `<div class="drawer-cfg-desc">${escapeHtml(cfg.description)}</div>` : '')
      + `</div>`
      + `<div class="drawer-cfg-btns">`
      + (isManaged
        ? (!cfg.isActive ? `<button type="button" class="btn-primary-sm btn-xs btn-cfg-activate">切换使用</button>` : '')
          + `<button type="button" class="btn-outline btn-xs btn-cfg-test-one">测连</button>`
        : (allowCustom
          ? (!cfg.isActive ? `<button type="button" class="btn-primary-sm btn-xs btn-cfg-activate">激活</button>` : '')
            + `<button type="button" class="btn-outline btn-xs btn-cfg-edit">编辑</button>`
            + `<button type="button" class="btn-ghost btn-xs btn-cfg-delete">删</button>`
          : '<span class="cat-pill">已锁定</span>'))
      + `</div>`
      + `</div>`;
  };

  const drawerSections = [];
  if (managedItems.length) {
    drawerSections.push(`<div class="ai-group-heading"><span>管理员统一托管 · 开箱即用</span><span class="box-hint">${managedItems.length} 条可用</span></div>`);
    drawerSections.push(managedItems.map(renderDrawerItem).join(''));
  }
  if (personalItems.length) {
    drawerSections.push(`<div class="ai-group-heading"><span>我的个人模型档案</span><span class="box-hint">${personalItems.length} 条</span></div>`);
    drawerSections.push(personalItems.map(renderDrawerItem).join(''));
  }
  drawerList.innerHTML = drawerSections.join('');

  const renderStrategyCard = (cfg) => {
    const isManaged = Boolean(cfg.isManaged || cfg.isGlobal);
    const ctxShort = formatTokenShort(cfg.contextWindow ?? 1048576);
    const reasonLbl = REASONING_LABELS[cfg.reasoningEffort || 'auto'] || 'auto';
    return `<div class="ai-cfg-card${cfg.isActive ? ' is-active-cfg' : ''}${isManaged ? ' is-managed-cfg' : ''}" data-cfg-id="${escapeHtml(cfg.id)}" data-cfg-remote="${cfg.remoteManaged ? '1' : '0'}">`
      + `<div class="ai-cfg-head">`
      + `<span class="ai-cfg-name">${escapeHtml(cfg.name)}</span>`
      + (cfg.isActive ? '<span class="verify-status-pill is-accurate">当前使用</span>' : `<span class="cat-pill">${isManaged ? '可用托管' : '备用档位'}</span>`)
      + `</div>`
      + `<div class="ai-cfg-badges">`
      + (isManaged ? '<span class="rule-tag tone-info">管理员统一托管</span>' : '')
      + (isManaged && cfg.isDefaultManaged ? '<span class="rule-tag tone-good">默认通道</span>' : '')
      + (isManaged && cfg.managedScopeLabel ? `<span class="cat-pill">${escapeHtml(cfg.managedScopeLabel)}</span>` : '')
      + (isManaged && cfg.remoteManaged ? '<span class="rule-tag tone-ochre">远端托管</span>' : '')
      + `<span class="rule-tag tone-info">${escapeHtml(cfg.provider)}</span>`
      + `<span class="rule-tag tone-good">上下文 ${ctxShort}</span>`
      + `<span class="rule-tag tone-ochre">思考 ${reasonLbl}</span>`
      + `</div>`
      + `<div class="ai-cfg-meta">`
      + `<div>模型：<strong>${escapeHtml(cfg.model)}</strong></div>`
      + (isManaged
        ? `<div>接入方式：<strong>服务端安全托管（免填 API Key）</strong></div>`
          + (cfg.description ? `<div>说明：${escapeHtml(cfg.description)}</div>` : '')
        : `<div>地址：${escapeHtml(cfg.baseUrl || '（默认/本地）')}</div>`
          + `<div>密钥：${escapeHtml(cfg.apiKey || (cfg.hasApiKey ? '已安全存录' : '未配置密钥'))}</div>`)
      + `</div>`
      + `<div class="ai-cfg-actions">`
      + (isManaged
        ? (!cfg.isActive ? `<button type="button" class="btn-primary-sm btn-cfg-activate">切换使用</button>` : '')
          + `<button type="button" class="btn-outline btn-cfg-test-one">测试连通</button>`
        : (allowCustom
          ? `<button type="button" class="btn-outline btn-cfg-edit">在抽屉编辑</button>`
            + `<button type="button" class="btn-outline btn-cfg-test-one">测试连通</button>`
            + (!cfg.isActive ? `<button type="button" class="btn-primary-sm btn-cfg-activate">设为激活</button>` : '')
            + `<button type="button" class="btn-ghost btn-cfg-delete">删除</button>`
          : '<span class="cat-pill">强制托管中 · 仅展示</span>'))
      + `</div>`
      + `</div>`;
  };

  const strategySections = [];
  if (managedItems.length) {
    strategySections.push(`<div class="ai-profile-group-head"><span>管理员统一托管通道（免配置开箱即用）</span><span class="box-hint">${managedItems.length} 条</span></div>`);
    strategySections.push(managedItems.map(renderStrategyCard).join(''));
  }
  if (personalItems.length) {
    strategySections.push(`<div class="ai-profile-group-head"><span>我的个人模型档案</span><span class="box-hint">${personalItems.length} 条</span></div>`);
    strategySections.push(personalItems.map(renderStrategyCard).join(''));
  }
  strategyList.innerHTML = strategySections.join('');
}

/**
 * 获取当前有效模式下的 AI 配置列表并同步顶栏胶囊与列表展示（兼容后端 SQLite 与纯浏览器 IndexedDB）。
 * @returns {Promise<void>}
 */
export async function loadAiConfigs() {
  if (isBrowserStorageMode()) {
    const items = await state.localClient.listAiConfigs({ includeSecret: false });
    const active = items.find((c) => c.isActive);
    const preset = active ? OFFLINE_PROVIDER_PRESETS.find((p) => p.id === active.provider) : null;
    state.aiConfigs = items;
    state.aiConfigsLoaded = true;
    state.aiPolicy = { enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 0 };
    state.managedQuota = null;
    state.aiStatus = active
      ? {
          configured: active.provider !== 'local-rule' && (!preset?.requiresApiKey || Boolean(active.hasApiKey)),
          provider: active.provider,
          model: active.model || '',
          name: active.name || '',
          contextWindow: active.contextWindow || 1048576,
          reasoningEffort: active.reasoningEffort || 'auto',
          source: 'personal',
          isManaged: false,
          allowUserCustomAi: true
        }
      : { configured: false, provider: '', model: '', name: '', contextWindow: 1048576, reasoningEffort: 'auto', source: 'none', isManaged: false, allowUserCustomAi: true };
    renderAiConfigLists();
    refreshHeaderStatus();
    return;
  }

  const configsRes = await apiJson('/api/ai/configs');
  state.aiConfigs = Array.isArray(configsRes.items) ? configsRes.items : [];
  state.aiConfigsLoaded = true;
  if (configsRes.aiPolicy) {
    state.aiPolicy = configsRes.aiPolicy;
  }
  state.managedQuota = configsRes.managedQuota || configsRes.aiStatus?.managedQuota || null;
  if (configsRes.aiStatus) {
    state.aiStatus = configsRes.aiStatus;
  }
  renderAiConfigLists();
  refreshHeaderStatus();
}

/**
 * 锁定底层页面滚动并精确计算滚动条宽度补偿（严防打开任意右侧抽屉时产生横向跳动或 CLS）。
 * @returns {void}
 */
function acquireDrawerScrollLock() {
  if (!document.documentElement.classList.contains('drawer-scroll-lock')) {
    const beforeWidth = document.body.getBoundingClientRect().width;
    document.documentElement.classList.add('drawer-scroll-lock');
    const scrollbarDelta = Math.max(0, Math.round(document.body.getBoundingClientRect().width - beforeWidth));
    document.documentElement.style.setProperty('--drawer-scrollbar-comp', `${scrollbarDelta}px`);
  }
}

/**
 * 当且仅当所有右侧抽屉与内置确认框均已关闭时释放页面滚动锁与宽度补偿。
 * @returns {void}
 */
function releaseDrawerScrollLockIfIdle() {
  if (!state.aiDrawerOpen && !state.accountDrawerOpen && !state.confirmModalOpen) {
    document.documentElement.classList.remove('drawer-scroll-lock');
    document.documentElement.style.removeProperty('--drawer-scrollbar-comp');
  }
}

/**
 * 从任意页面打开右侧滑出「AI 快捷配置抽屉」，绝不离开或打断当前正在浏览的卦盘。
 * @param {object} [options] - 打开选项。
 * @param {string} [options.presetId] - 打开后自动填入的服务商预设。
 * @param {number} [options.configId] - 打开后自动回填编辑的配置 ID。
 * @param {boolean} [options.fresh=false] - 是否打开空白新建表单。
 * @returns {Promise<void>}
 */
export async function openAiDrawer(options = {}) {
  if (state.accountDrawerOpen) closeAccountDrawer();
  const wasOpen = state.aiDrawerOpen;
  const preloaded = state.aiConfigsLoaded;
  state.aiDrawerOpen = true;
  closeRulePopover();

  const drawer = document.getElementById('ai-drawer');
  const backdrop = document.getElementById('ai-drawer-backdrop');

  if (!preloaded) {
    try {
      await loadAiConfigs();
    } catch (err) {
      showToast(`读取 AI 配置失败：${err.message}`);
    }
    if (!state.aiDrawerOpen) return;
  }

  if (options.presetId && isUserCustomAiAllowed()) {
    applyProviderPresetToForm(options.presetId);
  } else if (options.configId && isUserCustomAiAllowed()) {
    const found = state.aiConfigs.find((c) => Number(c.id) === Number(options.configId) && !c.isGlobal && !c.isManaged);
    if (found) populateAiFormFromConfig(found);
  } else if (options.fresh && isUserCustomAiAllowed()) {
    resetAiConfigForm();
  } else if (isUserCustomAiAllowed()) {
    const activePersonalCfg = state.aiConfigs.find((c) => c.isActive && !c.isGlobal && !c.isManaged);
    if (activePersonalCfg && !document.getElementById('ai-cfg-id').value && !document.getElementById('ai-cfg-name').value) {
      populateAiFormFromConfig(activePersonalCfg);
    } else {
      syncAiParamChips();
    }
  }

  acquireDrawerScrollLock();

  backdrop.classList.remove('is-hidden');
  backdrop.setAttribute('aria-hidden', 'false');
  if (!wasOpen) {
    window.clearTimeout(state.drawerSettleTimer);
    drawer.classList.remove('is-settled');
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    state.drawerSettleTimer = window.setTimeout(() => {
      state.drawerSettleTimer = null;
      if (state.aiDrawerOpen) drawer.classList.add('is-settled');
    }, 260);
  }

  if (preloaded) {
    try {
      await loadAiConfigs();
    } catch (err) {
      showToast(`读取 AI 配置失败：${err.message}`);
    }
  }
}

/**
 * 关闭右侧滑出「AI 快捷配置抽屉」。
 * @returns {void}
 */
export function closeAiDrawer() {
  state.aiDrawerOpen = false;
  window.clearTimeout(state.drawerSettleTimer);
  state.drawerSettleTimer = null;
  const drawer = document.getElementById('ai-drawer');
  const backdrop = document.getElementById('ai-drawer-backdrop');
  drawer.classList.remove('is-settled', 'is-open');
  drawer.setAttribute('aria-hidden', 'true');
  backdrop.classList.add('is-hidden');
  backdrop.setAttribute('aria-hidden', 'true');
  releaseDrawerScrollLockIfIdle();
}

/**
 * 解析当前浏览器 URL query 或 hash 中的邀请码参数（兼容 `?invite=CODE` 与 `#/?invite=CODE` / `#invite=CODE`）。
 * @returns {string} 提取并去除空白的邀请码，未携带时返回空字符串。
 */
export function parseUrlInviteCode() {
  const searchParams = new URLSearchParams(window.location.search || '');
  const fromSearch = (searchParams.get('invite') || '').trim();
  if (fromSearch) return fromSearch;
  const hashStr = String(window.location.hash || '').replace(/^#/, '');
  if (!hashStr) return '';
  const qIdx = hashStr.indexOf('?');
  const hashParams = new URLSearchParams(qIdx >= 0 ? hashStr.slice(qIdx + 1) : hashStr);
  return (hashParams.get('invite') || '').trim();
}

/**
 * 解析当前浏览器 URL query 或 hash 中的网站访问码参数（兼容 `?access=CODE` 与 `?accessCode=CODE`）。
 * @returns {string} 提取并去除空白的访问码，未携带时返回空字符串。
 */
export function parseUrlAccessCode() {
  const searchParams = new URLSearchParams(window.location.search || '');
  const fromSearch = (searchParams.get('access') || searchParams.get('accessCode') || '').trim();
  if (fromSearch) return fromSearch;
  const hashStr = String(window.location.hash || '').replace(/^#/, '');
  if (!hashStr) return '';
  const qIdx = hashStr.indexOf('?');
  const hashParams = new URLSearchParams(qIdx >= 0 ? hashStr.slice(qIdx + 1) : hashStr);
  return (hashParams.get('access') || hashParams.get('accessCode') || '').trim();
}

/**
 * 拉取全站注册与邀请政策（可选附带邀请码实时预检），并驱动注册表单与受邀横幅动态渲染。
 * @param {string} [inviteCode=''] - 可选待预检的邀请码。
 * @returns {Promise<{policy: object|null, invitePreview: object|null}>} 策略与邀请码预检结果。
 */
export async function fetchAuthPolicy(inviteCode = '') {
  const desktop = state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app';
  const base = desktop ? state.cloudServerUrl : (state.backendAvailable ? '' : (state.cloudServerUrl || ''));
  if ((desktop || !state.backendAvailable) && !base) {
    state.authPolicy = null;
    state.invitePreview = null;
    renderAuthPolicyAndInviteUi();
    return { policy: null, invitePreview: null };
  }
  const cleanCode = String(inviteCode || '').trim();
  const qs = cleanCode ? `?invite=${encodeURIComponent(cleanCode)}` : '';
  try {
    const res = await apiJson(`${base}/api/auth/policy${qs}`, undefined, 'GET', { token: '', skipAuthReset: true });
    state.authPolicy = res.policy || null;
    state.invitePreview = cleanCode ? (res.invitePreview || null) : null;
  } catch {
    state.invitePreview = null;
  }
  renderAuthPolicyAndInviteUi();
  if (state.accessGateRequired) renderSiteGatePolicyUi();
  return { policy: state.authPolicy, invitePreview: state.invitePreview };
}

/**
 * 根据当前全站注册与门禁策略更新全屏访问门禁页的标签显隐、策略横幅、受邀横幅与必填提示。
 * @returns {void}
 */
export function renderSiteGatePolicyUi() {
  const gate = document.getElementById('site-access-gate');
  if (!gate) return;
  const policy = state.authPolicy || {};
  const preview = state.invitePreview;
  const allowAccessCode = Boolean(policy.allowAccessCode);
  const regMode = policy.registrationMode || 'open';
  const modeMeta = REGISTRATION_POLICY_META[regMode] || REGISTRATION_POLICY_META.open;

  const regTabBtn = document.getElementById('btn-gate-tab-register');
  const acTabBtn = document.getElementById('btn-gate-tab-access');
  regTabBtn?.classList.toggle('is-hidden', regMode === 'closed');
  acTabBtn?.classList.toggle('is-hidden', !allowAccessCode);

  const descEl = document.getElementById('site-gate-desc');
  if (descEl) {
    descEl.textContent = allowAccessCode
      ? '本站开启了访问控制，可登录注册账号或凭管理员签发的限次访问码进入。'
      : '本站已开启强制登录访问控制，请先登录或注册账号后使用全部功能。';
  }

  const isReg = state.gateTab === 'register';
  const policyEl = document.getElementById('site-gate-policy-banner');
  const inviteEl = document.getElementById('site-gate-invite-banner');
  if (policyEl) {
    if (isReg && state.authPolicy) {
      policyEl.className = `auth-policy-banner tone-${modeMeta.tone}`;
      policyEl.innerHTML = `<span class="auth-policy-tag">${escapeHtml(modeMeta.label)}</span><span>${escapeHtml(modeMeta.desc)}</span>`;
    } else {
      policyEl.classList.add('is-hidden');
    }
  }
  if (inviteEl) {
    if (isReg && preview) {
      if (preview.valid) {
        const approveTag = preview.autoApprove ? '免审直通' : '提交后需审核';
        const roleTag = preview.role === 'admin' ? ' · 授予管理员角色' : '';
        const remainPart = preview.remainingUses != null && preview.remainingUses > 0 ? ` · 剩余 ${preview.remainingUses} 次` : '';
        inviteEl.className = 'auth-invite-banner is-valid';
        inviteEl.innerHTML = `<div class="auth-invite-banner-head"><strong>邀请码有效 · ${escapeHtml(preview.code)}</strong><span class="verify-status-pill is-accurate">${approveTag}</span></div>`
          + `<div class="auth-invite-banner-sub">${preview.inviterName ? `由 <strong>${escapeHtml(preview.inviterName)}</strong> 邀请` : '有效专属邀请码'}${roleTag}${remainPart}</div>`;
        if (preview.boundEmail && !document.getElementById('gate-reg-email').value.trim()) {
          document.getElementById('gate-reg-email').value = preview.boundEmail;
        }
      } else {
        inviteEl.className = 'auth-invite-banner is-invalid';
        inviteEl.innerHTML = `<div class="auth-invite-banner-head"><strong>邀请码不可用 · ${escapeHtml(preview.code || '')}</strong><span class="verify-status-pill is-inaccurate">无效</span></div>`
          + `<div class="auth-invite-banner-sub">${escapeHtml(preview.reason || '邀请码不存在、已过期或已用尽')}</div>`;
      }
    } else {
      inviteEl.classList.add('is-hidden');
    }
  }

  const emailRequired = Boolean(policy.requireEmailOnRegister || preview?.boundEmail);
  document.getElementById('gate-reg-email-label').textContent = emailRequired ? '邮箱（必填）' : '邮箱（可选）';
  document.getElementById('gate-reg-invite-label').textContent = regMode === 'invite_only' ? '邀请码（必填）' : '邀请码（可选）';
  const willNeedApproval = isReg && (
    regMode === 'approval'
    || (regMode === 'invite_or_approval' && !(preview?.valid && preview.autoApprove))
    || (regMode === 'invite_only' && preview?.valid && !preview.autoApprove)
  );
  document.getElementById('gate-reg-note-wrap').classList.toggle('is-hidden', !willNeedApproval);
  document.getElementById('gate-reg-note-label').textContent = policy.requireReasonOnApproval
    ? '申请说明 / 注册备注（必填）'
    : '申请说明 / 注册备注（可选）';
  const regBtn = document.getElementById('btn-gate-register-submit');
  if (regBtn) {
    if (regMode === 'closed') {
      regBtn.disabled = true;
      regBtn.textContent = '系统当前暂停开放注册';
    } else {
      regBtn.disabled = false;
      regBtn.textContent = willNeedApproval ? '提交注册申请（待审核）' : '注册并进入';
    }
  }
}

/**
 * 切换全站访问门禁页内的验证方式页签（账号登录 / 注册账号 / 访问码访问）。
 * @param {'login'|'register'|'access'} tab - 目标页签标识。
 * @returns {void}
 */
export function setSiteGateTab(tab) {
  const allowAccess = Boolean(state.authPolicy?.allowAccessCode);
  const regClosed = state.authPolicy?.registrationMode === 'closed';
  let next = tab;
  if (next === 'access' && !allowAccess) next = 'login';
  if (next === 'register' && regClosed) next = 'login';
  if (!['login', 'register', 'access'].includes(next)) next = 'login';
  state.gateTab = next;

  document.querySelectorAll('[data-gate-tab]').forEach((btn) => {
    const active = btn.dataset.gateTab === next;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.getElementById('gate-login-form')?.classList.toggle('is-hidden', next !== 'login');
  document.getElementById('gate-register-form')?.classList.toggle('is-hidden', next !== 'register');
  document.getElementById('gate-access-form')?.classList.toggle('is-hidden', next !== 'access');
  document.getElementById('site-gate-pending-receipt')?.classList.add('is-hidden');
  renderSiteGatePolicyUi();
}

/**
 * 显示全站强制访问控制门禁页并锁定底层主应用视图，支持按 URL 参数自动预填邀请码或访问码。
 * @param {{ tab?: 'login'|'register'|'access', inviteCode?: string, accessCode?: string, message?: string }} [options={}] - 门禁打开配置。
 * @returns {void}
 */
export function openSiteAccessGate(options = {}) {
  const gate = document.getElementById('site-access-gate');
  if (!gate) return;
  state.accessGateRequired = true;
  document.body.classList.add('is-access-gated');
  gate.classList.remove('is-hidden');
  gate.setAttribute('aria-hidden', 'false');

  if (options.inviteCode) {
    const regInvEl = document.getElementById('gate-reg-invite-code');
    if (regInvEl) regInvEl.value = options.inviteCode;
  }
  if (options.accessCode) {
    const acEl = document.getElementById('gate-access-code-input');
    if (acEl) acEl.value = String(options.accessCode).trim().toUpperCase();
  }

  const targetTab = options.tab
    || (options.accessCode && state.authPolicy?.allowAccessCode ? 'access' : (options.inviteCode ? 'register' : 'login'));
  setSiteGateTab(targetTab);

  if (options.message) {
    const msgId = state.gateTab === 'access'
      ? 'gate-access-msg'
      : (state.gateTab === 'register' ? 'gate-register-msg' : 'gate-login-msg');
    const msgEl = document.getElementById(msgId);
    if (msgEl) {
      msgEl.className = 'ai-test-result is-warn-alert';
      msgEl.textContent = options.message;
    }
  }
}

/**
 * 处理门禁页「账号登录」提交，验证通过后保存会话、清理门禁地址参数并重载进入主应用。
 * @param {Event} evt - 表单提交事件。
 * @returns {Promise<void>}
 */
export async function handleGateLoginSubmit(evt) {
  evt.preventDefault();
  if (state.authSubmitting) return;
  const account = document.getElementById('gate-login-account').value.trim();
  const password = document.getElementById('gate-login-password').value;
  const btn = document.getElementById('btn-gate-login-submit');
  const msgEl = document.getElementById('gate-login-msg');
  if (!account || !password) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '请输入用户名或邮箱及密码';
    return;
  }

  state.authSubmitting = true;
  btn.disabled = true;
  msgEl.className = 'ai-test-result';
  msgEl.textContent = '正在验证登录…';
  try {
    const isDesktop = state.backendAvailable && (state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app');
    const cloudUrl = state.cloudServerUrl || '';
    if (isDesktop && cloudUrl) {
      const res = await apiJson('/api/sync/connect', {
        remoteUrl: cloudUrl,
        claimLocalData: true,
        preview: true,
        mode: 'login',
        account,
        password,
        autoSync: true
      }, 'POST', { token: '' });
      if (!res.sync?.connected || !res.sync.user?.id || !res.sync.remoteUrl) {
        throw new Error('桌面同步未返回有效的账号绑定回执');
      }
      let conflictPolicy = null;
      let conflictKeys = null;
      try {
        const preview = await apiJson('/api/sync/preview', {}, 'POST');
        if (preview?.conflicts?.total > 0) {
          conflictPolicy = await promptSyncConflicts(preview.conflicts);
          conflictKeys = preview.conflicts.keys;
        }
      } catch {
        // 预览不可用时按常规增量同步
      }
      const runRes = await apiJson('/api/sync/run', {
        conflictPolicy: conflictPolicy || undefined,
        conflictKeys: conflictKeys || undefined
      }, 'POST');
      if (!runRes?.ok || !runRes.serverTime) throw new Error('首次同步未完成，请稍后重试');
      state.serverSyncState = runRes.sync || res.sync;
      state.storagePrefs = saveStoragePrefs({
        accountServer: res.sync.remoteUrl,
        user: res.sync.user,
        token: '',
        accessPassToken: '',
        accessPassServer: '',
        lastSyncedAt: runRes.serverTime,
        pendingSyncCount: 0
      });
    } else {
      const base = state.backendAvailable ? '' : cloudUrl;
      const res = await apiJson(`${base}/api/auth/login`, { account, password }, 'POST', { token: '' });
      if (!res.token || !res.user?.id) throw new Error('登录服务未返回有效会话');
      const accountServer = base || window.location.origin;
      state.storagePrefs = saveStoragePrefs({
        token: res.token,
        user: res.user,
        accountServer,
        accessPassToken: '',
        accessPassServer: '',
        pendingSyncCount: 0
      });
    }
    state.accessPass = null;
    if (window.history?.replaceState && (window.location.search.includes('access=') || window.location.search.includes('invite='))) {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('access');
      cleanUrl.searchParams.delete('accessCode');
      cleanUrl.searchParams.delete('invite');
      window.history.replaceState({}, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
    }
    window.location.reload();
  } catch (err) {
    msgEl.className = `ai-test-result ${err.code === 'ACCOUNT_PENDING' || err.code === 'ACCOUNT_LOCKED' ? 'is-warn-alert' : 'is-err'}`;
    msgEl.textContent = err.message || '登录失败';
  } finally {
    state.authSubmitting = false;
    btn.disabled = false;
  }
}

/**
 * 处理门禁页「注册账号」提交（支持审核回执展示或免审直通重载进入主应用）。
 * @param {Event} evt - 表单提交事件。
 * @returns {Promise<void>}
 */
export async function handleGateRegisterSubmit(evt) {
  evt.preventDefault();
  if (state.authSubmitting) return;
  const username = document.getElementById('gate-reg-username').value.trim();
  const displayName = document.getElementById('gate-reg-display-name').value.trim();
  const email = document.getElementById('gate-reg-email').value.trim();
  const inviteCode = document.getElementById('gate-reg-invite-code').value.trim();
  const registerNote = document.getElementById('gate-reg-note').value.trim();
  const password = document.getElementById('gate-reg-password').value;
  const passwordConfirm = document.getElementById('gate-reg-password-confirm').value;
  const btn = document.getElementById('btn-gate-register-submit');
  const msgEl = document.getElementById('gate-register-msg');

  if (state.authPolicy?.registrationMode === 'closed') {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '系统当前暂停开放注册，请联系管理员';
    return;
  }
  if (!username) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '请输入 2-32 位用户名';
    return;
  }
  const pwdErr = validatePasswordStrength(password);
  if (pwdErr) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = pwdErr;
    return;
  }
  if (password !== passwordConfirm) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '两次输入的密码不一致，请核对后重试';
    return;
  }
  if (state.authPolicy?.requireEmailOnRegister && !email) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '当前全站策略要求注册时必须填写绑定邮箱';
    return;
  }
  if (state.authPolicy?.registrationMode === 'invite_only' && !inviteCode) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '当前仅限邀请码注册，请填写有效邀请码';
    return;
  }

  state.authSubmitting = true;
  btn.disabled = true;
  msgEl.className = 'ai-test-result';
  msgEl.textContent = '正在提交注册…';
  try {
    const isDesktop = state.backendAvailable && (state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app');
    const cloudUrl = state.cloudServerUrl || '';
    if (isDesktop && cloudUrl) {
      const res = await apiJson('/api/sync/connect', {
        remoteUrl: cloudUrl,
        claimLocalData: true,
        preview: true,
        mode: 'register',
        username,
        email: email || undefined,
        displayName: displayName || username,
        inviteCode: inviteCode || undefined,
        registerNote: registerNote || undefined,
        password,
        autoSync: true
      }, 'POST', { token: '' });
      if (res.pendingApproval) {
        document.getElementById('gate-register-form').classList.add('is-hidden');
        document.getElementById('site-gate-policy-banner').classList.add('is-hidden');
        document.getElementById('site-gate-invite-banner').classList.add('is-hidden');
        document.getElementById('site-gate-pending-msg').textContent = res.message || '注册申请已提交，请等待管理员审核通过后登录。';
        document.getElementById('site-gate-pending-detail').innerHTML = `<div>申请账号：<strong>@${escapeHtml(res.user?.username || username)}</strong></div>`;
        document.getElementById('site-gate-pending-receipt').classList.remove('is-hidden');
        return;
      }
      if (!res.sync?.connected || !res.sync.user?.id || !res.sync.remoteUrl) {
        throw new Error('桌面同步未返回有效的账号绑定回执');
      }
      let conflictPolicy = null;
      let conflictKeys = null;
      try {
        const preview = await apiJson('/api/sync/preview', {}, 'POST');
        if (preview?.conflicts?.total > 0) {
          conflictPolicy = await promptSyncConflicts(preview.conflicts);
          conflictKeys = preview.conflicts.keys;
        }
      } catch {
        // 预览不可用时按常规增量同步
      }
      const runRes = await apiJson('/api/sync/run', {
        conflictPolicy: conflictPolicy || undefined,
        conflictKeys: conflictKeys || undefined
      }, 'POST');
      if (!runRes?.ok || !runRes.serverTime) throw new Error('首次同步未完成，请稍后重试');
      state.serverSyncState = runRes.sync || res.sync;
      state.storagePrefs = saveStoragePrefs({
        accountServer: res.sync.remoteUrl,
        user: res.sync.user,
        token: '',
        accessPassToken: '',
        accessPassServer: '',
        lastSyncedAt: runRes.serverTime,
        pendingSyncCount: 0
      });
    } else {
      const base = state.backendAvailable ? '' : cloudUrl;
      const res = await apiJson(`${base}/api/auth/register`, {
        username,
        email: email || undefined,
        displayName: displayName || username,
        password,
        inviteCode: inviteCode || undefined,
        registerNote: registerNote || undefined
      }, 'POST', { token: '' });

      if (res.pendingApproval) {
        document.getElementById('gate-register-form').classList.add('is-hidden');
        document.getElementById('site-gate-policy-banner').classList.add('is-hidden');
        document.getElementById('site-gate-invite-banner').classList.add('is-hidden');
        document.getElementById('site-gate-pending-msg').textContent = res.message || '注册申请已提交，请等待管理员审核通过后登录。';
        document.getElementById('site-gate-pending-detail').innerHTML = `<div>申请账号：<strong>@${escapeHtml(res.user?.username || username)}</strong></div>`;
        document.getElementById('site-gate-pending-receipt').classList.remove('is-hidden');
        return;
      }

      if (!res.token || !res.user?.id) throw new Error('注册未返回有效会话');
      const accountServer = base || window.location.origin;
      state.storagePrefs = saveStoragePrefs({ token: res.token, user: res.user, accountServer, accessPassToken: '', accessPassServer: '', pendingSyncCount: 0 });
    }
    state.accessPass = null;
    if (window.history?.replaceState && (window.location.search.includes('access=') || window.location.search.includes('invite='))) {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('access');
      cleanUrl.searchParams.delete('accessCode');
      cleanUrl.searchParams.delete('invite');
      window.history.replaceState({}, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
    }
    window.location.reload();
  } catch (err) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = err.message || '注册失败';
  } finally {
    state.authSubmitting = false;
    btn.disabled = false;
  }
}

/**
 * 处理门禁页「访问码访问」核销提交，校验通过即刻进入访客隔离工作空间并重载页面。
 * @param {Event} evt - 表单提交事件。
 * @returns {Promise<void>}
 */
export async function handleGateAccessCodeSubmit(evt) {
  evt.preventDefault();
  if (state.authSubmitting) return;
  const code = document.getElementById('gate-access-code-input').value.trim().toUpperCase();
  const btn = document.getElementById('btn-gate-access-submit');
  const msgEl = document.getElementById('gate-access-msg');
  if (!code) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '请输入管理员签发的网站访问码';
    return;
  }

  state.authSubmitting = true;
  btn.disabled = true;
  msgEl.className = 'ai-test-result';
  msgEl.textContent = '正在核验访问码…';
  try {
    const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
    const res = await apiJson(`${base}/api/auth/access-code/redeem`, { code }, 'POST', { token: '', skipAccessPass: true });
    if (!res.accessPass) throw new Error('服务端未下发访问通行证');
    state.accessPass = res.accessPass;
    state.storagePrefs = saveStoragePrefs({
      accessPassToken: String(res.passToken || ''),
      accessPassServer: base || window.location.origin
    });
    if (window.history?.replaceState && (window.location.search.includes('access=') || window.location.search.includes('accessCode='))) {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('access');
      cleanUrl.searchParams.delete('accessCode');
      window.history.replaceState({}, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
    }
    window.location.reload();
  } catch (err) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = err.message || '访问码无效或已达到次数上限';
  } finally {
    state.authSubmitting = false;
    btn.disabled = false;
  }
}

/**
 * 注销当前访客持有的网站访问码通行证，退回门禁验证状态或默认本机访客态。
 * @returns {Promise<void>}
 */
export async function handleAccessPassLogout() {
  try {
    const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
    await apiJson(`${base}/api/auth/access-code/logout`, {}, 'POST', { token: '', skipAuthReset: true });
  } catch {
    // 网络异常时继续清理并刷新以校验最新服务端门禁态
  }
  clearProtectedSwCache();
  state.accessPass = null;
  state.storagePrefs = saveStoragePrefs({ accessPassToken: '', accessPassServer: '' });
  window.location.reload();
}

/**
 * 实时评估注册或改密密码强度并更新三段式密码强度指示条。
 * @param {string} pwd - 当前输入密码。
 * @param {{ boxId?: string, labelId?: string, alwaysShowWhenNonEmpty?: boolean }} [options] - 可选目标指示条元素配置。
 * @returns {void}
 */
export function evaluatePasswordStrength(pwd, options = {}) {
  const boxId = options.boxId || 'auth-pwd-strength';
  const labelId = options.labelId || 'auth-pwd-strength-label';
  const box = document.getElementById(boxId);
  const labelEl = document.getElementById(labelId);
  if (!box || !labelEl) return;

  const val = String(pwd || '');
  const visible = options.alwaysShowWhenNonEmpty ? val.length > 0 : state.authMode === 'register';
  box.classList.toggle('is-hidden', !visible);
  if (!visible) return;

  let level = 0;
  if (val.length >= 8 && /[A-Za-z]/.test(val) && /\d/.test(val)) {
    level = 1;
    const variety = [/[a-z]/.test(val), /[A-Z]/.test(val), /\d/.test(val), /[^a-zA-Z0-9]/.test(val)].filter(Boolean).length;
    if (val.length >= 8 && variety >= 2) level = 2;
    if (val.length >= 10 && variety >= 3) level = 3;
  }

  const levelMeta = [
    { text: '密码强度：至少 8 位，含字母和数字', cls: '' },
    { text: '密码强度：弱（建议混合大小写与符号）', cls: 'is-weak' },
    { text: '密码强度：中（安全性良好）', cls: 'is-medium' },
    { text: '密码强度：强（高强度保护）', cls: 'is-strong' }
  ][level];

  box.className = `pwd-strength-box${levelMeta.cls ? ` ${levelMeta.cls}` : ''}`;
  labelEl.textContent = levelMeta.text;
  box.querySelectorAll('.pwd-strength-seg').forEach((seg) => {
    seg.classList.toggle('is-lit', Number(seg.dataset.seg) <= level);
  });
}

/**
 * 根据当前 `state.authPolicy` 与 `state.invitePreview` 动态渲染注册政策横幅、受邀横幅、必填字段标注与提交状态。
 * @returns {void}
 */
export function renderAuthPolicyAndInviteUi() {
  const isReg = state.authMode === 'register';
  const policy = state.authPolicy;
  const preview = state.invitePreview;
  const policyEl = document.getElementById('auth-policy-banner');
  const inviteEl = document.getElementById('auth-invite-banner');
  const emailLabelEl = document.getElementById('auth-email-label');
  const inviteLabelEl = document.getElementById('auth-invite-label');
  const noteWrapEl = document.getElementById('auth-register-note-wrap');
  const noteLabelEl = document.getElementById('auth-register-note-label');
  const submitBtn = document.getElementById('btn-auth-submit');

  const mode = policy?.registrationMode || 'open';
  const modeMeta = REGISTRATION_POLICY_META[mode] || REGISTRATION_POLICY_META.open;

  if (isReg && policy) {
    policyEl.className = `auth-policy-banner tone-${modeMeta.tone}`;
    policyEl.innerHTML = `<span class="auth-policy-tag">${escapeHtml(modeMeta.label)}</span><span>${escapeHtml(modeMeta.desc)}</span>`;
  } else {
    policyEl.classList.add('is-hidden');
  }

  if (isReg && preview) {
    if (preview.valid) {
      const approveTag = preview.autoApprove ? '免审直通' : '提交后需审核';
      const roleTag = preview.role === 'admin' ? ' · 授予管理员角色' : '';
      const inviterPart = preview.inviterName ? `由 <strong>${escapeHtml(preview.inviterName)}</strong> 邀请` : '有效专属邀请码';
      const emailPart = preview.boundEmail ? ` · 仅限绑定邮箱 <code>${escapeHtml(preview.boundEmail)}</code>` : '';
      const remainPart = preview.remainingUses != null && preview.remainingUses > 0 ? ` · 剩余 ${preview.remainingUses} 次` : '';
      inviteEl.className = 'auth-invite-banner is-valid';
      inviteEl.innerHTML = `<div class="auth-invite-banner-head"><strong>邀请码有效 · ${escapeHtml(preview.code)}</strong><span class="verify-status-pill is-accurate">${approveTag}</span></div>`
        + `<div class="auth-invite-banner-sub">${inviterPart}${roleTag}${emailPart}${remainPart}</div>`;
      if (preview.boundEmail && !document.getElementById('auth-email').value.trim()) {
        document.getElementById('auth-email').value = preview.boundEmail;
      }
    } else {
      inviteEl.className = 'auth-invite-banner is-invalid';
      inviteEl.innerHTML = `<div class="auth-invite-banner-head"><strong>邀请码不可用 · ${escapeHtml(preview.code || '')}</strong><span class="verify-status-pill is-inaccurate">无效</span></div>`
        + `<div class="auth-invite-banner-sub">${escapeHtml(preview.reason || '邀请码不存在、已过期或已用尽')}</div>`;
    }
  } else {
    inviteEl.classList.add('is-hidden');
  }

  const emailRequired = Boolean(policy?.requireEmailOnRegister || preview?.boundEmail);
  emailLabelEl.textContent = emailRequired ? '邮箱（必填）' : '邮箱（可选）';
  inviteLabelEl.textContent = mode === 'invite_only' ? '邀请码（必填）' : '邀请码（可选）';

  const willNeedApproval = isReg && (
    mode === 'approval'
    || (mode === 'invite_or_approval' && !(preview?.valid && preview.autoApprove))
    || (mode === 'invite_only' && preview?.valid && !preview.autoApprove)
  );
  noteWrapEl.classList.toggle('is-hidden', !willNeedApproval);
  noteLabelEl.textContent = policy?.requireReasonOnApproval
    ? '申请说明 / 注册备注（必填）'
    : '申请说明 / 注册备注（可选）';

  if (isReg) {
    if (mode === 'closed') {
      submitBtn.disabled = true;
      submitBtn.textContent = '系统当前暂停开放注册';
    } else {
      submitBtn.disabled = false;
      submitBtn.textContent = willNeedApproval ? '提交注册申请（待审核）' : '注册并登录';
    }
  } else {
    submitBtn.disabled = false;
    submitBtn.textContent = '登录';
  }
}

/**
 * 切换已登录「用户中心抽屉」四大清晰子页签（概览与数据 / 资料与安全 / 我的邀请 / 在线设备）。
 * @param {'overview'|'profile'|'invites'|'sessions'} tabId - 目标用户中心页签。
 * @param {boolean} [autoLoad=true] - 切换时是否按需拉取远端数据。
 * @returns {void}
 */
export function switchAccountTab(tabId, autoLoad = true) {
  const nextTab = ['overview', 'profile', 'invites', 'sessions'].includes(tabId) ? tabId : 'overview';
  state.accountTab = nextTab;
  document.querySelectorAll('[data-account-tab]').forEach((btn) => {
    const active = btn.dataset.accountTab === nextTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.account-tab-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.id === `account-panel-${nextTab}`);
  });

  if (!autoLoad || !getActiveUser()) return;
  if (nextTab === 'invites') loadAccountInvites();
  else if (nextTab === 'sessions') {
    loadAccountSessions();
    loadAccountSecurityLogs();
  }
  else if (nextTab === 'overview') renderAccountOverviewPanel();
}

/**
 * 渲染已登录用户中心「概览与数据」子页签的 4 格 Bento 个人统计卡与账号元信息。
 * @returns {void}
 */
export function renderAccountOverviewPanel() {
  const statsEl = document.getElementById('account-stats-grid');
  const metaEl = document.getElementById('account-meta-info');
  const user = getActiveUser();
  if (!statsEl || !metaEl || !user) return;

  const st = state.accountStats || {};
  const readingsCount = st.readingsCount ?? 0;
  const verifiedCount = st.verifiedCount ?? 0;
  const accText = st.accuracyRate != null && verifiedCount > 0 ? `${Math.round(Number(st.accuracyRate) * 100)}%` : '—';
  const stratVer = st.activeStrategyVersion ?? state.activeStrategy?.version ?? 1;

  statsEl.innerHTML =
    `<div class="account-stat-cell"><span class="account-stat-k">累计卦例</span><span class="account-stat-v">${escapeHtml(readingsCount)}</span></div>`
    + `<div class="account-stat-cell"><span class="account-stat-k">已验卦数</span><span class="account-stat-v">${escapeHtml(verifiedCount)}</span></div>`
    + `<div class="account-stat-cell is-accent"><span class="account-stat-k">综合准确率</span><span class="account-stat-v">${escapeHtml(accText)}</span></div>`
    + `<div class="account-stat-cell"><span class="account-stat-k">当前策略</span><span class="account-stat-v">v${escapeHtml(stratVer)}</span></div>`;

  const createdStr = user.createdAt ? String(user.createdAt).slice(0, 19).replace('T', ' ') : '—';
  const lastLoginStr = user.lastLoginAt ? String(user.lastLoginAt).slice(0, 19).replace('T', ' ') : '刚刚';
  const loginCount = user.loginCount ?? 1;
  const inviterText = user.inviterName
    ? `${user.inviterName}${user.inviteCode ? ` (${user.inviteCode})` : ''}`
    : (user.inviteCode ? `邀请码 ${user.inviteCode}` : '自主注册');
  const activeSessionsCount = st.activeSessionsCount ?? (state.accountSessions.length || null);

  metaEl.innerHTML =
    `<div class="sync-meta-row"><span>注册时间</span><strong class="mono-text">${escapeHtml(createdStr)}</strong></div>`
    + `<div class="sync-meta-row"><span>上次登录</span><strong class="mono-text">${escapeHtml(lastLoginStr)}</strong></div>`
    + `<div class="sync-meta-row"><span>累计登录</span><strong class="mono-text">${escapeHtml(loginCount)} 次</strong></div>`
    + (activeSessionsCount !== null ? `<div class="sync-meta-row"><span>在线设备</span><strong class="mono-text">${escapeHtml(activeSessionsCount)} 台</strong></div>` : '')
    + `<div class="sync-meta-row"><span>邀请来源</span><strong>${escapeHtml(inviterText)}</strong></div>`
    + (user.bio ? `<div class="account-bio-preview">${escapeHtml(user.bio)}</div>` : '');
}

/**
 * 显示客户端服务器选择；普通浏览器不展示或读取可修改的服务器配置。
 * @returns {void}
 */
export function renderClientServerSettings() {
  const settings = state.clientServer;
  const disclosure = document.getElementById('client-server-settings');
  disclosure.classList.toggle('is-hidden', !settings.editable);
  if (!settings.editable) {
    disclosure.open = false;
    return;
  }
  document.getElementById('client-server-current').textContent = settings.serverUrl || '未配置（离线使用）';
  document.getElementById('client-server-default').textContent = settings.defaultServerUrl || '未预置服务器';
  document.getElementById('client-server-source').textContent = settings.usesDefault ? '发行默认' : '自定义';
  document.getElementById('client-server-url').value = settings.serverUrl;
  document.getElementById('btn-client-server-reset').disabled = settings.usesDefault;
}

/**
 * 测试或切换客户端服务器；切换前确认并丢弃旧会话，原服务器的数据空间不迁移。
 * @param {Event} event 表单或按钮事件。
 * @param {'test'|'save'|'reset'} action 用户选择的操作。
 * @returns {Promise<void>}
 */
export async function handleClientServerSettings(event, action) {
  event.preventDefault();
  if (!state.clientServer.editable || state.serverSettingsBusy) return;
  const result = document.getElementById('client-server-result');
  const buttons = document.querySelectorAll('#client-server-form button');
  const input = document.getElementById('client-server-url');
  let switching = false;
  state.serverSettingsBusy = true;
  buttons.forEach(button => { button.disabled = true; });
  input.disabled = true;
  result.className = 'ai-test-result';
  try {
    const serverUrl = action === 'reset'
      ? state.clientServer.defaultServerUrl
      : validateClientServerUrl(input.value);
    const changed = serverUrl !== state.clientServer.serverUrl;
    if (action !== 'test' && (state.connection.autoSyncing || state.aiStreaming || state.authSubmitting)) {
      throw new Error('当前正在处理请求，请完成同步、解读或登录后再切换服务器');
    }
    if (serverUrl && (action === 'test' || (changed && action === 'save'))) {
      result.textContent = '正在测试连接…';
      const health = await probeServerHealth(serverUrl);
      if (!health.ok) throw new Error('未连接到可用的易道卷宗服务器，请检查地址、HTTPS 证书与网络');
      result.className = 'ai-test-result is-ok';
      result.textContent = `连接正常，延迟 ${health.latencyMs} ms`;
    }
    if (action === 'test') return;
    if (changed) {
      const confirmed = await openConfirmDialog({
        title: '切换服务器',
        message: serverUrl ? `将连接到 ${serverUrl}` : '恢复后将以离线方式使用。',
        detail: '当前账号将退出。原服务器记录保留在原数据空间，不会自动上传到新服务器。',
        confirmText: '切换并重新登录'
      });
      if (!confirmed) return;
    }
    const value = action === 'reset' || serverUrl === state.clientServer.defaultServerUrl ? null : serverUrl;
    let savedSettings;
    if (state.backendAvailable) {
      savedSettings = await apiJson('/api/client/server', { serverUrl: value }, 'PUT', { token: '', skipAuthReset: true });
    } else {
      saveClientServerOverride(value);
    }
    if (!changed) {
      state.clientServer = { ...state.clientServer, customServerUrl: value, usesDefault: value === null, ...savedSettings };
      renderClientServerSettings();
      result.className = 'ai-test-result is-ok';
      result.textContent = value === null ? '已恢复发行默认设置' : '服务器设置已保存';
      return;
    }
    switching = true;
    window.clearTimeout(state.connection.autoSyncTimer);
    window.clearInterval(state.connection.autoSyncPollTimer);
    window.clearInterval(state.connection.healthTimer);
    state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', lastSyncedAt: '', pendingSyncCount: 0, syncAiKeys: true, keyBackfillDone: false, aiConfigsSyncedAt: '' });
    state.serverSyncState = null;
    window.location.reload();
  } catch (err) {
    result.className = 'ai-test-result is-err';
    result.textContent = err.message;
  } finally {
    if (!switching) {
      state.serverSettingsBusy = false;
      input.disabled = false;
      buttons.forEach(button => { button.disabled = false; });
      document.getElementById('btn-client-server-reset').disabled = state.clientServer.usesDefault;
    }
  }
}

/**
 * 打开独立账号中心抽屉（支持自动接管邀请注册）。
 * @param {object} [options] - 可选打开参数。
 * @param {'login'|'register'} [options.authMode] - 未登录时预设登录或注册标签。
 * @param {string} [options.inviteCode] - 自动回填并预检的邀请码。
 * @param {'overview'|'profile'|'invites'|'sessions'} [options.accountTab] - 已登录时直达的子页签。
 * @returns {Promise<void>}
 */
export async function openAccountDrawer(options = {}) {
  if (state.aiDrawerOpen) closeAiDrawer();
  const wasOpen = state.accountDrawerOpen;
  state.accountDrawerOpen = true;
  closeRulePopover();

  if (!getActiveUser()) {
    if (options.inviteCode) document.getElementById('auth-invite-code').value = options.inviteCode;
    if (options.authMode) setAuthFormMode(options.authMode);
  } else if (options.accountTab) {
    switchAccountTab(options.accountTab, false);
  }

  refreshAccountStatus();
  renderClientServerSettings();
  acquireDrawerScrollLock();

  const drawer = document.getElementById('account-drawer');
  const backdrop = document.getElementById('account-drawer-backdrop');
  backdrop.classList.remove('is-hidden');
  backdrop.setAttribute('aria-hidden', 'false');
  if (!wasOpen) {
    window.clearTimeout(state.accountDrawerSettleTimer);
    drawer.classList.remove('is-settled');
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    state.accountDrawerSettleTimer = window.setTimeout(() => {
      state.accountDrawerSettleTimer = null;
      if (state.accountDrawerOpen) drawer.classList.add('is-settled');
    }, 260);
  }

  const isDesktop = state.backendAvailable && (state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app');
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
  if ((state.backendAvailable || base) && (state.storagePrefs.user || isDesktop)) {
    try {
      const meRes = await apiJson(`${base}/api/auth/me`, undefined, 'GET', { token: state.storagePrefs.token, skipAuthReset: true });
      if (meRes.authenticated && meRes.user) {
        state.storagePrefs = saveStoragePrefs({ user: meRes.user });
        state.accountStats = meRes.stats || null;
        if (meRes.policy) state.authPolicy = meRes.policy;
      } else if (!meRes.sync?.connected && (state.storagePrefs.token || state.storagePrefs.user)) {
        state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', lastSyncedAt: '', pendingSyncCount: 0 });
        state.localClient = createLocalDataClient();
        state.accountStats = null;
      }
      if (meRes.sync) state.serverSyncState = meRes.sync;
      refreshAccountStatus();
    } catch {
      // 网络波动时保留已渲染状态
    }
  }

  runHealthProbe({ silent: true });
  if (getActiveUser()) {
    switchAccountTab(state.accountTab, true);
    if (state.accountTab !== 'sessions') loadAccountSessions();
  } else {
    const typedInvite = options.inviteCode || document.getElementById('auth-invite-code').value.trim();
    await fetchAuthPolicy(typedInvite);
  }
}

/**
 * 重置用户中心状态；设置页作为普通视图，不涉及抽屉开关。
 * @returns {void}
 */
export function closeAccountDrawer() {
  state.accountDrawerOpen = false;
  window.clearTimeout(state.accountDrawerSettleTimer);
  state.accountDrawerSettleTimer = null;
  const drawer = document.getElementById('account-drawer');
  const backdrop = document.getElementById('account-drawer-backdrop');
  drawer.classList.remove('is-settled', 'is-open');
  drawer.setAttribute('aria-hidden', 'true');
  backdrop.classList.add('is-hidden');
  backdrop.setAttribute('aria-hidden', 'true');
  releaseDrawerScrollLockIfIdle();
}

/**
 * 切换登录抽屉中的「账号登录」与「注册新账号」表单模式，并同步注册政策与密码强度 UI。
 * @param {'login'|'register'} mode - 目标表单模式。
 * @returns {void}
 */
export function setAuthFormMode(mode) {
  state.authMode = mode === 'register' ? 'register' : 'login';
  const isReg = state.authMode === 'register';
  document.getElementById('btn-auth-mode-login').classList.toggle('is-active', !isReg);
  document.getElementById('btn-auth-mode-login').setAttribute('aria-selected', String(!isReg));
  document.getElementById('btn-auth-mode-register').classList.toggle('is-active', isReg);
  document.getElementById('btn-auth-mode-register').setAttribute('aria-selected', String(isReg));
  document.getElementById('auth-login-fields').classList.toggle('is-hidden', isReg);
  document.getElementById('auth-register-fields').classList.toggle('is-hidden', !isReg);
  document.getElementById('auth-password-confirm-wrap').classList.toggle('is-hidden', !isReg);
  document.getElementById('auth-pending-receipt').classList.add('is-hidden');
  document.getElementById('auth-form').classList.remove('is-hidden');
  document.getElementById('auth-form-msg').classList.add('is-hidden');
  document.getElementById('auth-password').setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
  evaluatePasswordStrength(document.getElementById('auth-password').value);
  renderAuthPolicyAndInviteUi();
}

/**
 * 登录合并前让用户在云端版本与本机版本之间做一次性选择。
 *
 * @param {{ total: number, byEntity: Record<string, number> }} conflicts 冲突统计
 * @returns {Promise<'local'|'cloud'>} local 表示保留本机，cloud 表示保留云端
 */
async function promptSyncConflicts(conflicts) {
  const labels = { readings: '卦录', verifications: '验卦', aiConfigs: 'AI 配置' };
  const parts = Object.entries(conflicts.byEntity || {})
    .filter(([, count]) => count > 0)
    .map(([entity, count]) => `${labels[entity] || entity} ${count} 条`);
  const keepLocal = await showAppConfirm({
    title: '检测到本机与云端数据冲突',
    message: `共 ${conflicts.total} 条记录两边内容不同：${parts.join('、')}。`,
    detail: '选择「保留本机」会把本机版本上传并覆盖云端；选择「保留云端」会以云端版本覆盖本机。未冲突的记录会正常合并。',
    confirmText: '保留本机',
    cancelText: '保留云端',
    danger: true
  });
  return keepLocal ? 'local' : 'cloud';
}

/**
 * 处理账号登录或动态策略注册提交（支持邀请码、注册备注、待审核回执与账户审核/禁用状态精确提示）。
 * @param {Event} evt - 表单提交事件。
 * @returns {Promise<void>}
 */
export async function handleAuthSubmit(evt) {
  evt.preventDefault();
  if (state.serverSettingsBusy) return;
  const submitBtn = document.getElementById('btn-auth-submit');
  const msgEl = document.getElementById('auth-form-msg');
  const password = document.getElementById('auth-password').value;
  const passwordConfirm = document.getElementById('auth-password-confirm').value;
  const isReg = state.authMode === 'register';

  const account = document.getElementById('auth-account').value.trim();
  const username = document.getElementById('auth-username').value.trim();
  const displayName = document.getElementById('auth-display-name').value.trim();
  const email = document.getElementById('auth-email').value.trim();
  const inviteCode = document.getElementById('auth-invite-code').value.trim();
  const registerNote = document.getElementById('auth-register-note').value.trim();

  if (isReg) {
    if (state.authPolicy?.registrationMode === 'closed') {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = '系统当前暂停开放注册，请联系管理员';
      return;
    }
    if (!username) {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = '请输入 2-32 位用户名';
      return;
    }
    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = passwordError;
      return;
    }
    if (password !== passwordConfirm) {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = '两次输入的密码不一致，请核对后重试';
      return;
    }
    if (state.authPolicy?.requireEmailOnRegister && !email) {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = '当前全站策略要求注册时必须填写绑定邮箱';
      return;
    }
    if (state.authPolicy?.registrationMode === 'invite_only' && !inviteCode) {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = '当前仅限邀请码注册，请填写有效邀请码';
      return;
    }
  } else if (!account) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '请输入用户名或邮箱';
    return;
  }

  const isDesktop = state.backendAvailable && (state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app');
  const cloudUrl = state.cloudServerUrl || '';
  if (!state.backendAvailable && !cloudUrl) {
    msgEl.className = 'ai-test-result is-err';
    msgEl.textContent = '当前为纯单机离线版，暂未绑定云端服务器';
    showToast('当前为纯单机离线版，暂未绑定云端服务器');
    return;
  }

  state.authSubmitting = true;
  submitBtn.disabled = true;
  msgEl.className = 'ai-test-result';
  msgEl.textContent = isReg ? '正在提交注册…' : '正在验证登录…';

  try {
    let pendingResult = null;
    if (isDesktop && cloudUrl) {
      const res = await apiJson('/api/sync/connect', {
        remoteUrl: cloudUrl,
        claimLocalData: true,
        preview: true,
        mode: state.authMode,
        account: isReg ? undefined : account,
        username: isReg ? username : undefined,
        email: isReg ? (email || undefined) : undefined,
        displayName: isReg ? (displayName || username) : undefined,
        inviteCode: isReg ? (inviteCode || undefined) : undefined,
        registerNote: isReg ? (registerNote || undefined) : undefined,
        password,
        autoSync: true
      });
      if (res.pendingApproval) {
        pendingResult = res;
      } else {
        if (!res.sync?.connected || !res.sync.user?.id || !res.sync.remoteUrl) {
          throw new Error('桌面同步未返回有效的账号绑定回执');
        }
        let conflictPolicy = null;
        let conflictKeys = null;
        try {
          const preview = await apiJson('/api/sync/preview', {}, 'POST');
          if (preview?.conflicts?.total > 0) {
            conflictPolicy = await promptSyncConflicts(preview.conflicts);
            conflictKeys = preview.conflicts.keys;
          }
        } catch {
          // 预览不可用时按常规增量同步
        }
        const runRes = await apiJson('/api/sync/run', {
          conflictPolicy: conflictPolicy || undefined,
          conflictKeys: conflictKeys || undefined
        }, 'POST');
        if (!runRes?.ok || !runRes.serverTime) throw new Error('首次同步未完成，请稍后重试');
        const syncedAt = runRes.serverTime;
        state.serverSyncState = runRes.sync || res.sync;
        const accountServer = res.sync.remoteUrl;
        const user = res.sync.user;
        state.localClient = createLocalDataClient(accountServer, user.id);
        state.storagePrefs = saveStoragePrefs({
          accountServer,
          user,
          token: '',
          lastSyncedAt: syncedAt,
          pendingSyncCount: 0
        });
        showToast(conflictPolicy ? '已登录并按你的选择合并云端与本机数据' : '已登录并开启云端无感自动同步');
      }
    } else {
      const base = state.backendAvailable ? '' : cloudUrl;
      const endpoint = `${base}/api/auth/${isReg ? 'register' : 'login'}`;
      const body = isReg
        ? {
            username,
            email: email || undefined,
            displayName: displayName || username,
            password,
            inviteCode: inviteCode || undefined,
            registerNote: registerNote || undefined,
          }
        : { account, password };
      const res = await apiJson(endpoint, body, 'POST', { token: '' });

      if (res.pendingApproval) {
        pendingResult = res;
      } else {
        const token = res.token || '';
        const user = res.user || null;
        if (!token || !user?.id) throw new Error('登录服务未返回有效会话');
        const accountServer = base || window.location.origin;
        state.localClient = createLocalDataClient(accountServer, user.id);
        const prevPrefs = loadStoragePrefs();
        const sameAccount = prevPrefs.user?.id === user.id
          && normalizeServerUrl(prevPrefs.accountServer) === normalizeServerUrl(accountServer);
        state.storagePrefs = saveStoragePrefs({
          token,
          user,
          accountServer,
          pendingSyncCount: 0,
          lastSyncedAt: sameAccount ? prevPrefs.lastSyncedAt : '',
          keyBackfillDone: sameAccount ? prevPrefs.keyBackfillDone : false,
          aiConfigsSyncedAt: sameAccount ? prevPrefs.aiConfigsSyncedAt : ''
        });

        let syncNote = '';
        if (!isDesktop) {
          const guestClient = createLocalDataClient();
          const guest = await guestClient.exportAllForSync({ fullAiConfigs: true });
          const accountSnapshot = await state.localClient.exportAllForSync({ fullAiConfigs: true });
          const hasGuestData = Object.values(guest).some((items) => Array.isArray(items) && items.length > 0);
          const hasLocalData = hasGuestData || Object.values(accountSnapshot).some((items) => Array.isArray(items) && items.length > 0);
          let syncConflictPolicy = null;
          let syncConflictKeys = null;
          if (hasLocalData) {
            let guestMerge = guest;
            let bumpGuestRecords = false;
            try {
              const remote = await fetchRemoteSyncSnapshot({ serverUrl: base, token });
              bumpGuestRecords = true;
              const ignoreMissingLocalApiKey = !isBrowserStorageMode();
              const guestConflicts = findSyncConflicts(guest, remote, { ignoreMissingLocalApiKey });
              const accountConflicts = findSyncConflicts(accountSnapshot, remote, { ignoreMissingLocalApiKey });
              const conflicts = mergeSyncConflicts(guestConflicts, accountConflicts);
              if (conflicts.total > 0) {
                syncConflictPolicy = await promptSyncConflicts(conflicts);
                syncConflictKeys = conflicts.keys;
                if (syncConflictPolicy === 'cloud') {
                  guestMerge = filterSyncSnapshot(guest, guestConflicts);
                } else {
                  guestMerge = bumpSyncSnapshot(guest, guestConflicts);
                  const accountPick = pickSyncSnapshot(accountSnapshot, accountConflicts);
                  if (Object.values(accountPick).some((items) => Array.isArray(items) && items.length > 0)) {
                    await state.localClient.applyRemoteSyncChanges(bumpSyncSnapshot(accountPick, accountConflicts));
                  }
                }
              }
            } catch {
              // 云端快照不可用时按常规 LWW 合并
            }
            await state.localClient.applyRemoteSyncChanges(bumpGuestRecords ? bumpAllSyncRecords(guestMerge) : guestMerge);
          }
          const syncStartedLocalIso = new Date().toISOString();
          const synced = await syncWithAccountServer({
            localClient: state.localClient,
            serverUrl: base,
            token,
            since: state.storagePrefs.lastLocalSyncedAt || '',
            pullSince: state.storagePrefs.lastSyncedAt,
            persistApiKeys: isBrowserStorageMode(),
            keyBackfill: !state.storagePrefs.keyBackfillDone,
            aiConfigsSince: state.storagePrefs.aiConfigsSyncedAt,
            conflictPolicy: syncConflictPolicy,
            conflictKeys: syncConflictKeys
          });
          if (hasGuestData) {
            await guestClient.clearAllData().catch(() => {});
          }
          if (state.storagePrefs.token === token) {
            state.storagePrefs = saveStoragePrefs({
              lastSyncedAt: synced.serverTime,
              lastLocalSyncedAt: syncStartedLocalIso,
              keyBackfillDone: true,
              aiConfigsSyncedAt: synced.aiConfigsSyncedAt || state.storagePrefs.aiConfigsSyncedAt
            });
          }
          syncNote = synced.stats.pushed > 0 ? `，已合并 ${synced.stats.pushed} 条本机记录` : '';
        }
        showToast(`欢迎，${user?.displayName || user?.username || '易友'}${syncNote}`);
      }
    }

    document.getElementById('auth-password').value = '';
    document.getElementById('auth-password-confirm').value = '';

    if (pendingResult) {
      const pUser = pendingResult.user || { username, displayName: displayName || username, email };
      document.getElementById('auth-form').classList.add('is-hidden');
      msgEl.classList.add('is-hidden');
      const receiptEl = document.getElementById('auth-pending-receipt');
      document.getElementById('auth-pending-msg').textContent = pendingResult.message || '注册申请已提交，请等待管理员审核通过后登录。';
      document.getElementById('auth-pending-detail').innerHTML =
        `<div class="sync-meta-row"><span>申请用户名</span><strong class="mono-text">@${escapeHtml(pUser.username || username)}</strong></div>`
        + `<div class="sync-meta-row"><span>显示昵称</span><strong>${escapeHtml(pUser.displayName || displayName || username)}</strong></div>`
        + (pUser.email ? `<div class="sync-meta-row"><span>绑定邮箱</span><strong class="mono-text">${escapeHtml(pUser.email)}</strong></div>` : '')
        + `<div class="sync-meta-row"><span>审核状态</span><strong class="admin-status-badge is-pending">待管理员审核</strong></div>`;
      receiptEl.classList.remove('is-hidden');
      showToast('注册申请已提交，请等待管理员审核');
      return;
    }

    if (isReg && state.pendingUrlInviteCode) {
      state.pendingUrlInviteCode = '';
      if (window.history?.replaceState && window.location.search.includes('invite=')) {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('invite');
        window.history.replaceState({}, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
      }
    }

    msgEl.classList.add('is-hidden');
    state.aiConfigsLoaded = false;
    state.accountTab = 'overview';
    if (isBrowserStorageMode()) {
      state.activeStrategy = await state.localClient.getActiveStrategy();
    } else {
      const [currentRes, meRes] = await Promise.all([
        apiJson('/api/strategy/current'),
        apiJson('/api/auth/me', undefined, 'GET', { skipAuthReset: true }).catch(() => null)
      ]);
      state.activeStrategy = currentRes.strategy || currentRes;
      if (meRes?.user) {
        state.storagePrefs = saveStoragePrefs({ user: meRes.user });
        state.accountStats = meRes.stats || null;
      }
    }
    refreshAccountStatus();
    await loadAiConfigs();
    loadSiteAnnouncements().catch(() => {});
    runHealthProbe({ silent: true });
    if (isCurrentUserAdmin()) {
      closeAccountDrawer();
      switchView('admin', 'users');
    } else {
      switchAccountTab('overview', true);
      loadAccountSessions();
      if (state.activeView === 'ledger') {
        await loadLedgerReadings();
      } else if (state.activeView === 'strategy') {
        await strategyCtrl.loadStrategyCenter();
      }
    }
  } catch (err) {
    const code = err.code || '';
    if (code === 'ACCOUNT_PENDING' || code === 'ACCOUNT_REJECTED' || code === 'ACCOUNT_DISABLED' || code === 'ACCOUNT_LOCKED') {
      const toneCls = code === 'ACCOUNT_PENDING' || code === 'ACCOUNT_LOCKED' ? 'is-warn-alert' : 'is-err';
      const badgeLabel = code === 'ACCOUNT_PENDING'
        ? '待审核'
        : code === 'ACCOUNT_REJECTED'
          ? '审核未通过'
          : code === 'ACCOUNT_LOCKED'
            ? '临时锁定'
            : '账号已禁用';
      const badgeCls = code === 'ACCOUNT_PENDING' || code === 'ACCOUNT_LOCKED'
        ? 'is-pending'
        : (code === 'ACCOUNT_REJECTED' ? 'is-rejected' : 'is-disabled');
      msgEl.className = `ai-test-result auth-status-alert ${toneCls}`;
      msgEl.innerHTML = `<div class="auth-status-alert-head"><span class="admin-status-badge ${badgeCls}">${badgeLabel}</span><strong>${escapeHtml(err.message)}</strong></div>`
        + (err.reviewNote ? `<div class="auth-status-alert-note">审核意见：${escapeHtml(err.reviewNote)}</div>` : '');
    } else {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = err.message;
    }
  } finally {
    state.authSubmitting = false;
    submitBtn.disabled = false;
  }
}

/**
 * 更新当前已登录账号的展示昵称、邮箱、个人简介或登录密码（支持改密后一键下线其他设备）。
 * @param {Event} evt - 资料修改表单提交事件。
 * @returns {Promise<void>}
 */
export async function handleProfileUpdate(evt) {
  evt.preventDefault();
  const displayName = document.getElementById('profile-display-name').value.trim();
  const email = document.getElementById('profile-email').value.trim();
  const bio = document.getElementById('profile-bio').value.trim();
  const currentPassword = document.getElementById('profile-current-password').value;
  const newPassword = document.getElementById('profile-new-password').value;
  const newPasswordConfirm = document.getElementById('profile-new-password-confirm')?.value || '';
  const revokeOtherSessions = document.getElementById('profile-revoke-others').checked;
  const saveBtn = document.getElementById('btn-profile-save');
  const msgEl = document.getElementById('profile-form-msg');
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');

  const showProfileMsg = (cls, text) => {
    if (!msgEl) return;
    msgEl.className = `ai-test-result ${cls}`;
    msgEl.textContent = text;
  };

  if (!displayName) {
    showProfileMsg('is-err', '显示昵称不能为空');
    return;
  }
  if (newPassword) {
    if (!currentPassword) {
      showProfileMsg('is-err', '修改登录密码时必须填写当前密码');
      return;
    }
    const passwordError = validatePasswordStrength(newPassword);
    if (passwordError) {
      showProfileMsg('is-err', passwordError);
      showToast(passwordError);
      return;
    }
    if (newPassword !== newPasswordConfirm) {
      showProfileMsg('is-err', '两次输入的新密码不一致，请核对后重试');
      return;
    }
  }

  saveBtn.disabled = true;
  saveBtn.textContent = '保存中…';
  try {
    const res = await apiJson(
      `${base}/api/auth/profile`,
      {
        displayName,
        email,
        bio,
        avatarUrl: state.profileAvatarDirty ? (state.profileAvatarDraft || '') : undefined,
        currentPassword: currentPassword || undefined,
        newPassword: newPassword || undefined,
        revokeOtherSessions: Boolean(newPassword && revokeOtherSessions)
      },
      'PUT',
      { token: state.storagePrefs.token }
    );
    state.profileAvatarDirty = false;
    if (res.user) {
      state.profileAvatarDraft = res.user.avatarUrl || null;
      state.storagePrefs = saveStoragePrefs({ user: res.user });
      if (state.serverSyncState?.connected) {
        state.serverSyncState = { ...state.serverSyncState, user: res.user };
      }
      refreshAccountStatus();
      if (state.currentView === 'admin' && res.user.role === 'admin') {
        adminCtrl.loadAdminUsers().catch(() => {});
      }
    }
    document.getElementById('profile-current-password').value = '';
    document.getElementById('profile-new-password').value = '';
    const confirmInput = document.getElementById('profile-new-password-confirm');
    if (confirmInput) confirmInput.value = '';
    const pwdDetails = document.getElementById('profile-password-section');
    if (pwdDetails) pwdDetails.open = false;
    evaluatePasswordStrength('', { boxId: 'profile-pwd-strength', labelId: 'profile-pwd-strength-label', alwaysShowWhenNonEmpty: true });
    const extraNote = res.revokedOtherCount > 0 ? `，已自动下线 ${res.revokedOtherCount} 台其他设备` : '';
    showProfileMsg('is-ok', `账号资料与安全设置已保存${extraNote}`);
    showToast(`账号资料与安全设置已保存${extraNote}`);
    if (res.revokedOtherCount > 0) loadAccountSessions();
  } catch (err) {
    showProfileMsg('is-err', `保存失败：${err.message}`);
    showToast(`保存资料失败：${err.message}`);
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = '保存资料与安全设置';
  }
}

/**
 * 导入个人备份（加密备份先提示密码解密；按运行态对接账号导入、桌面本机库导入或 IndexedDB 整包合并，忽略备份里的明文密码字段）。
 * @param {File} file - 用户选择的 JSON 备份文件。
 * @returns {Promise<void>}
 */
export async function handleImportAccountData(file) {
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    let parsed = raw;
    if (isEncryptedBackup(raw)) {
      const promptRes = await showAppPrompt({
        title: '输入备份密码',
        message: '这个备份文件已加密，需要输入导出时设置的密码。',
        confirmText: '解密并导入',
        input: { label: '备份密码', placeholder: '输入备份密码', type: 'password', required: true }
      });
      if (!promptRes.confirmed) return;
      parsed = await decryptBackup(raw, promptRes.value);
    }
    const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
    const isDesktopRuntime = state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app';
    if (getActiveUser() && (state.backendAvailable || base) && state.connection.online && (!isDesktopRuntime || state.storagePrefs.token)) {
      if (Array.isArray(parsed)) {
        // 旧版/兼容格式：纯卦录数组走批量导入，账号导入接口只认 bundle
        const res = await apiJson(`${base}/api/readings/import`, { items: parsed }, 'POST', { token: state.storagePrefs.token });
        showToast(`导入成功：入库 ${res.imported ?? 0} 条，跳过 ${res.skipped ?? 0} 条`);
      } else {
        const res = await apiJson(`${base}/api/account/import`, parsed, 'POST', { token: state.storagePrefs.token });
        const imp = res.imported || {};
        showToast(`导入合并成功：卦录 ${imp.readings ?? 0} 条 / 验卦 ${imp.verifications ?? 0} 条 / 解卦 ${imp.interpretations ?? 0} 条 / AI 配置 ${imp.aiConfigs ?? 0} 条`);
      }
      const meRes = await apiJson(`${base}/api/auth/me`, undefined, 'GET', { token: state.storagePrefs.token, skipAuthReset: true }).catch(() => null);
      if (meRes?.stats) {
        state.accountStats = meRes.stats;
        renderAccountOverviewPanel();
      }
      scheduleAutoSync('account-import');
    } else if (isDesktopRuntime && state.backendAvailable) {
      // 桌面端未登录：导入写本机 SQLite，而不是空的浏览器暂存
      if (Array.isArray(parsed)) {
        const res = await apiJson('/api/readings/import', { items: parsed }, 'POST', {});
        showToast(`导入成功：入库 ${res.imported ?? 0} 条，跳过 ${res.skipped ?? 0} 条`);
      } else {
        const res = await apiJson('/api/account/local-import', parsed, 'POST', {});
        const imp = res.imported || {};
        showToast(`导入合并成功：卦录 ${imp.readings ?? 0} 条 / 验卦 ${imp.verifications ?? 0} 条 / 解卦 ${imp.interpretations ?? 0} 条 / AI 配置 ${imp.aiConfigs ?? 0} 条`);
      }
      if (getActiveUser()) scheduleAutoSync('account-import');
    } else if (isBrowserStorageMode() || getActiveUser()) {
      const isBundle = parsed && !Array.isArray(parsed)
        && ['readings', 'verifications', 'interpretations', 'strategies', 'aiConfigs'].some((key) => Array.isArray(parsed[key]));
      if (isBundle) {
        // 完整备份恢复：五类数据按更新时间合并，备份含明文 Key 时一并写入，掩码 Key 保留本机已有值
        const res = await state.localClient.applyRemoteSyncChanges(parsed, { persistApiKeys: true, activateFirstAiConfig: true, skipDeletedAiConfigs: true });
        showToast(`已恢复至本机：合并 ${res.pulled ?? 0} 条记录`);
      } else {
        const items = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.readings) ? parsed.readings : []);
        const res = await state.localClient.importReadings(items);
        showToast(`已导入至本机暂存：${res.imported ?? 0} 条`);
      }
      if (getActiveUser()) {
        // 写入本机镜像后标记待同步，恢复连接时再推到云端
        if (state.backendAvailable) {
          state.storagePrefs = saveStoragePrefs({ pendingSyncCount: Number(state.storagePrefs.pendingSyncCount || 0) + 1 });
        }
        scheduleAutoSync('account-import');
      }
    } else {
      throw new Error('当前无法连接服务端，请恢复网络后重试');
    }
    state.aiConfigsLoaded = false;
    await loadAiConfigs().catch(() => {});
    if (state.activeView === 'settings') renderSettingsView();
    if (state.activeView === 'ledger') await loadLedgerReadings();
    else if (state.activeView === 'strategy') await strategyCtrl.loadStrategyCenter();
  } catch (err) {
    showToast(`导入恢复数据失败：${err.message}`);
  }
}

/**
 * 校验当前密码后清空当前账号个人卦录与验卦数据（对接 `POST /api/account/clear-data`）。
 * @returns {Promise<void>}
 */
export async function handleClearAccountData() {
  const promptRes = await showAppPrompt({
    title: '清空个人卦录数据',
    message: '此操作将永久清空您名下全部卦录、验卦复盘与 AI 解卦记录，且不可撤销。',
    detail: '建议先点击上方「导出我的全部数据」留存备份，再输入当前登录密码确认。',
    confirmText: '确认清空数据',
    danger: true,
    input: {
      label: '当前登录密码',
      placeholder: '请输入当前密码以验证身份',
      type: 'password',
      required: true,
      minLength: 1
    }
  });
  if (!promptRes.confirmed) return;

  try {
    const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
    const res = await apiJson(
      `${base}/api/account/clear-data`,
      { password: promptRes.value, includeStrategies: false },
      'POST',
      { token: state.storagePrefs.token }
    );
    const clr = res.cleared || {};
    showToast(`已清空个人数据（卦录 ${clr.readings ?? 0} 条 / 验卦 ${clr.verifications ?? 0} 条）`);
    const meRes = await apiJson(`${base}/api/auth/me`, undefined, 'GET', { token: state.storagePrefs.token, skipAuthReset: true }).catch(() => null);
    if (meRes?.stats) state.accountStats = meRes.stats;
    renderAccountOverviewPanel();
    scheduleAutoSync('clear-data');
    if (state.activeView === 'ledger') await loadLedgerReadings();
    else if (state.activeView === 'strategy') await strategyCtrl.loadStrategyCenter();
  } catch (err) {
    showToast(`清空数据失败：${err.message}`);
  }
}

/**
 * 校验当前密码后永久注销当前登录账号（对接 `DELETE /api/account`），完成后自动清理本地登录态。
 * @returns {Promise<void>}
 */
export async function handleSelfDeleteAccount() {
  const activeUser = getActiveUser();
  const promptRes = await showAppPrompt({
    title: '永久注销当前账号',
    message: `确定要永久注销账号「${activeUser?.displayName || activeUser?.username || ''}」吗？`,
    detail: '注销后将清除云端账号、全部卦录、邀请码与活跃设备会话，无法恢复。',
    confirmText: '永久注销账号',
    danger: true,
    input: {
      label: '当前登录密码',
      placeholder: '请输入当前密码以确认注销',
      type: 'password',
      required: true,
      minLength: 1
    }
  });
  if (!promptRes.confirmed) return;

  try {
    const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
    await apiJson(
      `${base}/api/account`,
      { password: promptRes.value },
      'DELETE',
      { token: state.storagePrefs.token }
    );
    state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', lastSyncedAt: '', pendingSyncCount: 0 });
    state.localClient = createLocalDataClient();
    state.serverSyncState = null;
    state.accountStats = null;
    state.accountInvitesData = null;
    state.accountSessions = [];
    state.accountSecurityLogs = [];
    state.aiConfigsLoaded = false;
    adminCtrl.resetAdminRuntimeState();
    refreshAccountStatus();
    await loadAiConfigs();
    loadSiteAnnouncements().catch(() => {});
    showToast('账号已永久注销，感谢您的使用');
  } catch (err) {
    showToast(`注销账号失败：${err.message}`);
  }
}

/**
 * 拉取当前登录用户的个人邀请配额、专属邀请码及已受邀易友列表（对接 `GET /api/account/invites`）。
 * @returns {Promise<void>}
 */
export async function loadAccountInvites() {
  const listEl = document.getElementById('my-invites-list');
  const friendsEl = document.getElementById('my-invited-users-list');
  if (!listEl || !friendsEl) return;

  const activeUser = getActiveUser();
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
  if (!activeUser || (!state.backendAvailable && !base)) {
    listEl.innerHTML = '<div class="ai-empty-hint">离线模式下暂不可使用云端邀请功能。</div>';
    friendsEl.innerHTML = '<div class="ai-empty-hint">暂无受邀易友记录。</div>';
    return;
  }

  listEl.innerHTML = '<div class="ai-empty-hint">正在加载邀请码与配额…</div>';
  try {
    const res = await apiJson(`${base}/api/account/invites`, undefined, 'GET', { token: state.storagePrefs.token });
    state.accountInvitesData = res;
    renderAccountInvites();
  } catch (err) {
    listEl.innerHTML = `<div class="ai-empty-hint">读取邀请信息失败：${escapeHtml(err.message)}</div>`;
  }
}

/**
 * 渲染用户中心「我的邀请」子页签的配额状态、个人邀请码列表及已成功邀请的易友。
 * @returns {void}
 */
export function renderAccountInvites() {
  const data = state.accountInvitesData;
  const badgeEl = document.getElementById('my-invite-quota-badge');
  const hintEl = document.getElementById('my-invite-policy-hint');
  const controlsEl = document.getElementById('my-invite-create-controls');
  const createBtn = document.getElementById('btn-my-invite-create');
  const listEl = document.getElementById('my-invites-list');
  const friendsEl = document.getElementById('my-invited-users-list');
  const friendsCountEl = document.getElementById('my-invited-users-count');
  if (!data || !listEl || !friendsEl) return;

  const allowed = Boolean(data.allowed);
  const unlimited = Boolean(data.unlimited);
  const quota = Number(data.quota ?? 0);
  const createdCount = Number(data.createdCount ?? 0);
  const remaining = unlimited ? Infinity : Math.max(0, Number(data.remainingQuota ?? (quota - createdCount)));
  const autoApprove = Boolean(data.autoApprove);

  badgeEl.textContent = !allowed
    ? '未开放个人邀请'
    : (unlimited ? `不限配额（已建 ${createdCount} 枚）` : `剩余配额 ${remaining} / ${quota}`);
  badgeEl.className = `rule-tag ${allowed && (unlimited || remaining > 0) ? 'tone-good' : 'tone-warn'}`;
  hintEl.textContent = allowed
    ? (autoApprove
      ? '通过您的专属邀请链接注册的新易友将免审核直通，注册后立即生效登录。'
      : '通过您的专属邀请链接注册的新易友将进入管理员审核队列。')
    : '当前全站策略未开启普通用户自主邀请权限，如需邀请码请联系系统管理员。';
  controlsEl.classList.toggle('is-hidden', !allowed);
  createBtn.disabled = !allowed || (!unlimited && remaining <= 0);
  createBtn.textContent = !unlimited && remaining <= 0 ? '个人邀请配额已用满' : '一键生成专属邀请码';

  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) {
    listEl.innerHTML = '<div class="ai-empty-hint">尚未生成专属邀请码，点击上方按钮即可一键创建并分享。</div>';
  } else {
    listEl.innerHTML = items.map((inv) => {
      const eff = inv.effectiveStatus || inv.status || 'active';
      const stMeta = INVITE_STATUS_META[eff] || INVITE_STATUS_META.active;
      const maxStr = Number(inv.maxUses) === 0 ? '不限' : String(inv.maxUses ?? 1);
      const expStr = inv.expiresAt ? String(inv.expiresAt).slice(0, 16).replace('T', ' ') : '永久有效';
      const usages = Array.isArray(inv.usages) ? inv.usages : [];
      return `<div class="my-invite-item" data-my-invite-id="${escapeHtml(inv.id)}" data-my-invite-code="${escapeHtml(inv.code)}">`
        + `<div class="my-invite-top">`
        + `<code class="invite-code-mono">${escapeHtml(inv.code)}</code>`
        + `<span class="admin-status-badge ${stMeta.cls}">${stMeta.label}</span>`
        + `<span class="cat-pill">已用 ${escapeHtml(inv.usedCount ?? 0)} / ${escapeHtml(maxStr)}</span>`
        + `</div>`
        + `<div class="my-invite-meta">有效期至：${escapeHtml(expStr)}${inv.note ? ` · ${escapeHtml(inv.note)}` : ''}</div>`
        + (usages.length
          ? `<div class="admin-invite-usages"><span class="box-hint">受邀：</span>${usages.map((u) => `<span class="admin-cohort-chip">@${escapeHtml(u.username)}</span>`).join('')}</div>`
          : '')
        + `<div class="my-invite-actions">`
        + `<button type="button" class="btn-outline btn-xs btn-my-invite-copy-code">复制邀请码</button>`
        + `<button type="button" class="btn-secondary btn-xs btn-my-invite-copy-link">复制邀请链接</button>`
        + (eff === 'active' ? `<button type="button" class="btn-ghost btn-xs btn-my-invite-revoke">吊销</button>` : '')
        + `</div>`
        + `</div>`;
    }).join('');
  }

  const friends = Array.isArray(data.invitedUsers) ? data.invitedUsers : [];
  friendsCountEl.textContent = `${friends.length} 人`;
  if (!friends.length) {
    friendsEl.innerHTML = '<div class="ai-empty-hint">暂无通过您邀请码注册的易友。</div>';
  } else {
    friendsEl.innerHTML = friends.map((u) => {
      const joinedAt = u.createdAt ? String(u.createdAt).slice(0, 16).replace('T', ' ') : '';
      return `<div class="invited-friend-row">`
        + `<span class="invited-friend-name">${escapeHtml(u.displayName || u.username)} <span class="mono-text">(@${escapeHtml(u.username)})</span></span>`
        + `<span class="box-hint">${escapeHtml(joinedAt)}</span>`
        + `</div>`;
    }).join('');
  }
}

/**
 * 为当前登录用户生成一枚新的个人专属邀请码（对接 `POST /api/account/invites`）。
 * @returns {Promise<void>}
 */
export async function handleCreatePersonalInvite() {
  const btn = document.getElementById('btn-my-invite-create');
  const maxUses = Number.parseInt(document.getElementById('my-invite-max-uses').value, 10) || 1;
  const expiresInDays = Number.parseInt(document.getElementById('my-invite-expires').value, 10) || 0;
  const note = document.getElementById('my-invite-note').value.trim();
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');

  btn.disabled = true;
  btn.textContent = '生成中…';
  try {
    const res = await apiJson(
      `${base}/api/account/invites`,
      { maxUses, expiresInDays: expiresInDays > 0 ? expiresInDays : undefined, note: note || undefined },
      'POST',
      { token: state.storagePrefs.token }
    );
    document.getElementById('my-invite-note').value = '';
    const code = res.invite?.code || '';
    if (code) {
      await copyTextToClipboard(buildInviteShareUrl(code), `已生成邀请码 ${code} 并复制完整邀请链接`);
    } else {
      showToast('已生成专属邀请码');
    }
    await loadAccountInvites();
  } catch (err) {
    showToast(`生成邀请码失败：${err.message}`);
  } finally {
    btn.disabled = false;
    renderAccountInvites();
  }
}

/**
 * 拉取并渲染当前登录账号的全部在线设备会话列表（对接 `GET /api/auth/sessions`）。
 * @returns {Promise<void>}
 */
export async function loadAccountSessions() {
  const listEl = document.getElementById('account-sessions-list');
  const countEl = document.getElementById('account-sessions-count');
  const revokeAllBtn = document.getElementById('btn-revoke-other-sessions');
  if (!listEl || !countEl) return;

  const activeUser = getActiveUser();
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
  if (!activeUser || (!state.backendAvailable && !base)) {
    state.accountSessions = [];
    countEl.textContent = '0';
    if (revokeAllBtn) revokeAllBtn.disabled = true;
    listEl.innerHTML = '<div class="ai-empty-hint">纯本机模式下无云端多设备会话。</div>';
    return;
  }

  listEl.innerHTML = '<div class="ai-empty-hint">正在读取在线设备会话…</div>';
  try {
    const res = await apiJson(`${base}/api/auth/sessions`, undefined, 'GET', { token: state.storagePrefs.token });
    const items = Array.isArray(res.items) ? res.items : [];
    state.accountSessions = items;
    countEl.textContent = String(items.length);
    const otherCount = items.filter((s) => !s.isCurrent).length;
    if (revokeAllBtn) revokeAllBtn.disabled = otherCount === 0;

    if (!items.length) {
      listEl.innerHTML = '<div class="ai-empty-hint">暂未查询到活跃云端会话。</div>';
      return;
    }

    listEl.innerHTML = items.map((s) => {
      const deviceText = s.deviceLabel || (s.userAgent ? String(s.userAgent).slice(0, 64) : '未知终端设备');
      const lastSeen = s.lastSeenAt ? String(s.lastSeenAt).slice(0, 19).replace('T', ' ') : (s.createdAt ? String(s.createdAt).slice(0, 19).replace('T', ' ') : '刚刚');
      const createdStr = s.createdAt ? String(s.createdAt).slice(0, 16).replace('T', ' ') : '';
      const expiresStr = s.expiresAt ? String(s.expiresAt).slice(0, 10) : '';
      const ipText = s.ip || '本地回环';
      return `<div class="session-device-card${s.isCurrent ? ' is-current' : ''}" data-session-id="${escapeHtml(s.id)}">`
        + `<div class="session-device-info">`
        + `<div class="session-device-title-row">`
        + `<span class="session-device-name" title="${escapeHtml(s.userAgent || deviceText)}">${escapeHtml(deviceText)}</span>`
        + (s.isCurrent ? '<span class="verify-status-pill is-accurate">当前会话</span>' : '<span class="cat-pill">其他设备</span>')
        + `</div>`
        + `<div class="session-device-meta">IP：${escapeHtml(ipText)} · 活跃：${escapeHtml(lastSeen)}${createdStr ? ` · 登录：${escapeHtml(createdStr)}` : ''}${expiresStr ? ` · 有效至 ${escapeHtml(expiresStr)}` : ''}</div>`
        + `</div>`
        + (!s.isCurrent
          ? `<div class="session-device-actions"><button type="button" class="btn-danger-outline btn-xs btn-session-revoke">下线该设备</button></div>`
          : '')
        + `</div>`;
    }).join('');
  } catch (err) {
    countEl.textContent = '—';
    if (revokeAllBtn) revokeAllBtn.disabled = true;
    listEl.innerHTML = `<div class="ai-empty-hint">获取会话列表暂不可用：${escapeHtml(err.message)}</div>`;
  }
}

/**
 * 拉取并渲染当前登录账号近期安全动态（登录、失败登录告警、改密、资料变更与会话吊销等）。
 * @returns {Promise<void>}
 */
export async function loadAccountSecurityLogs() {
  const listEl = document.getElementById('account-security-logs-list');
  if (!listEl) return;

  const activeUser = getActiveUser();
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
  if (!activeUser || (!state.backendAvailable && !base)) {
    state.accountSecurityLogs = [];
    listEl.innerHTML = '<div class="ai-empty-hint">离线模式下暂无云端安全动态。</div>';
    return;
  }

  listEl.innerHTML = '<div class="ai-empty-hint">正在读取近期安全动态…</div>';
  try {
    const res = await apiJson(`${base}/api/account/security-logs?limit=25`, undefined, 'GET', { token: state.storagePrefs.token });
    const items = Array.isArray(res.items) ? res.items : [];
    state.accountSecurityLogs = items;
    if (!items.length) {
      listEl.innerHTML = '<div class="ai-empty-hint">暂无近期安全动态记录。</div>';
      return;
    }
    listEl.innerHTML = items.map((row) => {
      const meta = AUDIT_ACTION_META[row.action] || { label: row.action, tone: '' };
      const failed = String(row.status || 'ok').toLowerCase() !== 'ok';
      const timeText = row.createdAt ? String(row.createdAt).slice(0, 19).replace('T', ' ') : '';
      const ipText = row.ip || '本机';
      return `<div class="security-log-row${failed ? ' is-failed' : ''}">`
        + `<div class="security-log-main">`
        + `<span class="audit-action-badge${meta.tone ? ` tone-${meta.tone}` : ''}">${escapeHtml(meta.label)}</span>`
        + `<span class="security-log-ip mono-text">${escapeHtml(ipText)}</span>`
        + `</div>`
        + `<span class="security-log-time mono-text">${escapeHtml(timeText)}</span>`
        + `</div>`;
    }).join('');
  } catch (err) {
    listEl.innerHTML = `<div class="ai-empty-hint">读取安全动态失败：${escapeHtml(err.message)}</div>`;
  }
}

/**
 * 一键远程下线当前账号除当前设备外的全部其他在线会话（对接 `POST /api/auth/sessions/revoke-others`）。
 * @returns {Promise<void>}
 */
export async function handleRevokeOtherSessions() {
  const otherCount = state.accountSessions.filter((s) => !s.isCurrent).length;
  if (!otherCount) {
    showToast('当前仅此一台设备在线，无需下线其他设备');
    return;
  }
  const confirmed = await openConfirmDialog({
    title: '一键下线其他全部设备',
    message: `确定要强制下线除当前终端外的全部 ${otherCount} 台在线设备吗？`,
    detail: '下线后其他设备将立即退出登录，需要重新输入密码验证。',
    confirmText: '确认全部下线',
    danger: true
  });
  if (!confirmed) return;

  try {
    const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
    const res = await apiJson(`${base}/api/auth/sessions/revoke-others`, {}, 'POST', { token: state.storagePrefs.token });
    showToast(`已成功下线 ${res.revokedCount ?? otherCount} 台其他设备`);
    await loadAccountSessions();
  } catch (err) {
    showToast(`下线其他设备失败：${err.message}`);
  }
}

const BACKUP_SCOPE_KEYS = ['readings', 'verifications', 'interpretations', 'strategies', 'aiConfigs'];

/**
 * 按所选范围导出个人数据（已登录调 `GET /api/account/export`；桌面端未登录调本机数据库导出；浏览器离线导出 IndexedDB 备份）。
 * @param {object} [options] - 导出参数。
 * @param {string[]} [options.scopes] - 需要包含的数据类别键，默认全部。
 * @param {boolean} [options.includeKeys] - 是否在备份中包含明文 API Key。
 * @param {'encrypted'|'plain'} [options.format] - 导出格式，默认加密备份。
 * @returns {Promise<void>}
 */
export async function handleExportAccountData(options = {}) {
  const scopes = (Array.isArray(options.scopes) ? options.scopes : BACKUP_SCOPE_KEYS).filter((key) => BACKUP_SCOPE_KEYS.includes(key));
  if (!scopes.length) {
    showToast('请至少选择一个导出范围');
    return;
  }
  if ((scopes.includes('verifications') || scopes.includes('interpretations')) && !scopes.includes('readings')) {
    showToast('验卦和 AI 解卦需要连同卦录一起导出');
    return;
  }
  // Key 只属于 AI 配置，未勾选 AI 配置时不请求明文，避免无意义地把密钥带进响应
  const wantKeys = Boolean(options.includeKeys) && scopes.includes('aiConfigs');
  const format = options.format === 'plain' ? 'plain' : 'encrypted';
  if (format === 'encrypted' && !globalThis.crypto?.subtle) {
    showToast('当前环境不支持加密导出（需要 HTTPS 或本机地址），请在设置中改用明文 JSON');
    return;
  }
  let password = '';
  if (format === 'plain') {
    const confirmed = await openConfirmDialog({
      title: wantKeys ? '导出明文备份（含 API Key）' : '导出明文备份',
      message: wantKeys
        ? '备份文件是明文 JSON，任何人都能直接读出全部卦录与 API Key。'
        : '备份文件是明文 JSON，任何人都能直接读取其中内容。',
      detail: '明文备份只适合临时迁移到可信设备；建议改用加密备份。',
      confirmText: '仍然导出明文',
      danger: true
    });
    if (!confirmed) return;
  } else {
    const first = await showAppPrompt({
      title: '设置备份密码',
      message: '导出文件会用这个密码加密，导入时需要输入同一密码。',
      detail: '密码不会保存在文件里，忘记后无法恢复备份内容。',
      confirmText: '下一步',
      input: { label: '备份密码', placeholder: '至少 8 位', type: 'password', required: true, minLength: 8 }
    });
    if (!first.confirmed) return;
    const second = await showAppPrompt({
      title: '确认备份密码',
      message: '再次输入同一密码，避免导出后发现记错。',
      confirmText: '确认导出',
      input: { label: '再次输入密码', placeholder: '重复输入备份密码', type: 'password', required: true, minLength: 8 }
    });
    if (!second.confirmed) return;
    if (first.value !== second.value) {
      showToast('两次输入的备份密码不一致');
      return;
    }
    password = first.value;
  }

  const activeUser = getActiveUser();
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
  const dateTag = new Date().toISOString().slice(0, 10);
  const keyQuery = wantKeys ? '?includeKeys=1' : '';
  const isDesktopRuntime = state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app';

  try {
    let bundle = null;
    let sourceLabel = '本机';

    if (activeUser && (state.backendAvailable || base) && state.connection.online && (!isDesktopRuntime || state.storagePrefs.token)) {
      if (wantKeys && !state.storagePrefs.token) throw new Error('导出明文 API Key 需要登录令牌，请重新登录');
      const headers = { Accept: 'application/json' };
      if (state.storagePrefs.token && (wantKeys || (!state.serverSyncState?.connected && new URL(base || window.location.origin).origin === new URL(state.storagePrefs.accountServer || window.location.origin).origin))) {
        headers.Authorization = `Bearer ${state.storagePrefs.token}`;
      }
      const res = await fetch(`${base}/api/account/export${keyQuery}`, {
        method: 'GET',
        headers,
        credentials: base ? 'omit' : 'same-origin'
      });
      if (res.status === 401) {
        handleAuthExpiredSession();
        return;
      }
      if (res.status === 429) {
        const sec = Number.parseInt(res.headers.get('retry-after') || '', 10) || 10;
        showToast(notifyRateLimit(sec));
        return;
      }
      if (!res.ok) throw new Error(`账号数据导出失败（HTTP ${res.status}）`);
      if (!(res.headers.get('content-type') || '').includes('application/json')) {
        throw new Error('账号数据导出返回了非 JSON 响应');
      }
      bundle = JSON.parse(await res.text());
      sourceLabel = '云端账号';
    } else if (isDesktopRuntime && state.backendAvailable) {
      // 桌面端未登录：数据在本机 SQLite，不能退回空的 IndexedDB 快照
      const res = await fetch(`/api/account/local-export${keyQuery}`, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (!res.ok) throw new Error(`本机数据库导出失败（HTTP ${res.status}）`);
      bundle = JSON.parse(await res.text());
      sourceLabel = '本机数据库';
    }

    if (!bundle) {
      // 登录后离线时账号数据可能暂存在本机镜像里，仍需可导出
      bundle = await state.localClient.exportAccountBundle({ includeKeys: wantKeys });
      sourceLabel = '本机';
    }

    const picked = { ...bundle };
    for (const key of BACKUP_SCOPE_KEYS) {
      if (!scopes.includes(key)) delete picked[key];
    }
    // 账号身份字段与恢复无关，导出时一并去掉，避免按范围导出仍带出邮箱/用户名
    delete picked.user;
    delete picked.ownerId;
    const encrypted = format === 'encrypted';
    const jsonText = JSON.stringify(encrypted ? await encryptBackup(picked, password) : picked, null, 2);
    const fileSuffix = encrypted ? '-加密' : (wantKeys ? '-含Key' : '');

    saveTextFile(`易道卷宗-个人数据备份-${dateTag}${fileSuffix}.json`, 'application/json;charset=utf-8', jsonText);
    showToast(encrypted
      ? `已导出${sourceLabel}加密备份`
      : `已导出${sourceLabel}明文备份（${wantKeys ? '含 API Key' : '密钥已脱敏'}）`);
  } catch (err) {
    showToast(`导出个人数据失败：${err.message}`);
  }
}

/**
 * 退出当前账号会话，平滑回退至本机存储并完整保留本机副本。
 * @returns {Promise<void>}
 */
export async function handleAuthLogout() {
  try {
    if (state.backendAvailable && state.serverSyncState?.connected) {
      await apiJson('/api/sync/disconnect', {});
      state.serverSyncState = null;
    } else if (state.storagePrefs.token || state.storagePrefs.user) {
      const base = state.backendAvailable ? '' : (state.cloudServerUrl || state.storagePrefs.accountServer || '');
      await apiJson(`${base}/api/auth/logout`, {}, 'POST', { token: state.storagePrefs.token, skipAuthReset: true });
    }
  } catch (err) {
    if (err.status !== 401) {
      showToast('未能确认退出。请在恢复连接后重试，再将设备交给其他人。');
      return;
    }
  }

  clearProtectedSwCache();
  state.accessPass = null;
  state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', accessPassToken: '', accessPassServer: '', lastSyncedAt: '', pendingSyncCount: 0 });
  // 重新载入后不保留前一账号的工作台、AI 对话或后台未完成的请求。
  window.location.reload();
}

/* ==========================================================================
   本机 Harness Skill 一键安装中心（策略演进第 4 子页签）
   ========================================================================== */

/**
 * 扫描本机已安装的常用 AI Harness 工具目录并渲染一键安装面板。
 * @returns {Promise<void>}
 */
export async function loadSkillHarnesses() {
  if (!state.supportsLocalHarnessInstall) return;
  const listEl = document.getElementById('skill-harness-list');
  const noticeEl = document.getElementById('skill-platform-notice');
  const btnAll = document.getElementById('btn-skill-install-detected');
  const btnSel = document.getElementById('btn-skill-install-selected');

  listEl.innerHTML = '<div class="ai-empty-hint">正在扫描本机 AI Harness 目录…</div>';
  noticeEl.classList.add('is-hidden');
  btnAll.disabled = false;
  btnSel.disabled = false;

  try {
    const res = await apiJson('/api/skill/harnesses');
    state.skillData = res;
    renderSkillHarnessPanel();
  } catch (err) {
    state.skillData = { supported: false, reason: `探测本机 Harness 失败：${err.message}` };
    renderSkillHarnessPanel();
  }
}

/**
 * 根据 `state.skillData` 渲染本机 Harness 卡片网格、状态徽章与 `--selfcheck` 校验结果。
 * @returns {void}
 */
export function renderSkillHarnessPanel() {
  const data = state.skillData || { supported: false, reason: '等待扫描' };
  const listEl = document.getElementById('skill-harness-list');
  const noticeEl = document.getElementById('skill-platform-notice');
  const btnAll = document.getElementById('btn-skill-install-detected');
  const btnSel = document.getElementById('btn-skill-install-selected');
  const btnCustom = document.getElementById('btn-skill-install-custom');

  if (!data.supported) {
    const cliCmd = 'node src/cli.mjs --install-skill detected';
    noticeEl.classList.remove('is-hidden');
    noticeEl.innerHTML =
      `<div><strong>本机 Harness 安装说明：</strong>${escapeHtml(data.reason || '当前环境不支持直接读写本机 Harness 目录。')}</div>`
      + `<div class="skill-cli-row">`
      + `<code class="skill-cli-code">${cliCmd}</code>`
      + `<button type="button" class="btn-outline btn-xs" id="btn-copy-skill-cli" data-copy-cli="${cliCmd}">复制 CLI 命令</button>`
      + `</div>`;
    listEl.innerHTML = '';
    btnAll.disabled = true;
    btnSel.disabled = true;
    btnCustom.disabled = true;
    return;
  }

  noticeEl.classList.add('is-hidden');
  btnAll.disabled = false;
  btnSel.disabled = false;
  btnCustom.disabled = false;

  const harnesses = Array.isArray(data.harnesses) ? data.harnesses : [];
  if (!harnesses.length) {
    listEl.innerHTML = '<div class="ai-empty-hint">未检索到可展示的 Harness 列表。</div>';
    return;
  }

  listEl.innerHTML = harnesses.map((h) => {
    const checkRes = state.skillSelfcheckMap[h.id];
    const cardCls = h.installed ? 'is-installed' : h.detected ? 'is-detected' : '';
    const statusBadge = h.installed
      ? '<span class="verify-status-pill is-accurate">已安装</span>'
      : h.detected
        ? '<span class="rule-tag tone-info">已检测到</span>'
        : '<span class="cat-pill">未检测到</span>';
    const selfcheckBadge = checkRes
      ? (checkRes.selfcheckPassed
        ? '<span class="rule-tag tone-good">--selfcheck 15/15 PASS</span>'
        : `<span class="rule-tag tone-danger">校验异常</span>`)
      : (h.installed && h.hasScript ? '<span class="rule-tag tone-good">脚本就绪</span>' : '');

    return `<article class="skill-card ${cardCls}" data-harness-id="${escapeHtml(h.id)}">`
      + `<div class="skill-card-head">`
      + `<label class="skill-card-check">`
      + `<input type="checkbox" class="skill-target-checkbox" value="${escapeHtml(h.id)}"${h.detected ? ' checked' : ''}>`
      + `<span>${escapeHtml(h.name)}</span>`
      + `</label>`
      + `<div class="skill-card-badges">${statusBadge}${selfcheckBadge}</div>`
      + `</div>`
      + `<div class="skill-card-path" title="${escapeHtml(h.targetDir)}">${escapeHtml(h.targetDir)}</div>`
      + (h.description ? `<p class="skill-card-desc">${escapeHtml(h.description)}</p>` : '')
      + `<div class="skill-card-actions">`
      + `<button type="button" class="btn-primary-sm btn-xs btn-skill-install-one">${h.installed ? '更新 Skill' : '安装 Skill'}</button>`
      + (h.installed ? `<button type="button" class="btn-ghost btn-xs btn-skill-uninstall-one">卸载</button>` : '')
      + `</div>`
      + `</article>`;
  }).join('');
}

/**
 * 调用 POST /api/skill/install 批量或单个安装自包含易学 Skill 并回显 `--selfcheck` 结果。
 * @param {object} options - 安装参数（targets 数组或 customDir）。
 * @returns {Promise<void>}
 */
export async function installSkillTargets({ targets, customDir = '' } = {}) {
  if (!state.supportsLocalHarnessInstall) return;
  const resultEl = document.getElementById('skill-action-result');
  resultEl.classList.remove('is-hidden');
  resultEl.textContent = '正在打包自包含 Skill 并执行独立 `--selfcheck` 验证…';

  try {
    const res = await apiJson('/api/skill/install', {
      targets: customDir ? undefined : targets,
      customDir: customDir || undefined,
      runSelfcheck: true
    });
    const list = Array.isArray(res.results) ? res.results : [];
    for (const item of list) {
      if (item.id) state.skillSelfcheckMap[item.id] = item;
    }
    const passCount = list.filter((r) => r.ok && r.selfcheckPassed).length;
    const summary = list.length
      ? `安装完成：成功 ${res.installedCount ?? passCount} 个，失败 ${res.failedCount ?? 0} 个（--selfcheck 15/15 PASS：${passCount}/${list.length}）。`
      : '未命中任何已检测的本机 Harness，可勾选指定项或填写自定义路径安装。';
    resultEl.textContent = summary;
    showToast(summary);
    await loadSkillHarnesses();
  } catch (err) {
    resultEl.textContent = `安装失败：${err.message}`;
    showToast(`Skill 安装失败：${err.message}`);
  }
}

/**
 * 调用 POST /api/skill/uninstall 精准卸载指定 Harness 中的 Skill 副本。
 * @param {string} targetId - Harness ID。
 * @returns {Promise<void>}
 */
export async function uninstallSkillTarget(targetId) {
  if (!state.supportsLocalHarnessInstall) return;
  const resultEl = document.getElementById('skill-action-result');
  resultEl.classList.remove('is-hidden');
  resultEl.textContent = `正在卸载 ${targetId} 中的 Skill…`;

  try {
    const res = await apiJson('/api/skill/uninstall', { targetId });
    delete state.skillSelfcheckMap[targetId];
    const msg = res.removed ? `已精准卸载 ${targetId} 内的 yijing-divination Skill` : `${targetId} 未发现已安装的 Skill 目录`;
    resultEl.textContent = msg;
    showToast(msg);
    await loadSkillHarnesses();
  } catch (err) {
    resultEl.textContent = `卸载失败：${err.message}`;
    showToast(`卸载失败：${err.message}`);
  }
}

/**
 * 拉取当前服务商可用模型列表（支持后端代理与纯浏览器直连两种模式）。
 * @returns {Promise<void>}
 */
export async function fetchAvailableModels() {
  const btn = document.getElementById('btn-fetch-models');
  const idVal = document.getElementById('ai-cfg-id').value;
  btn.disabled = true;
  btn.textContent = '拉取中…';

  try {
    let res;
    if (isBrowserStorageMode()) {
      const existing = idVal ? await state.localClient.getAiConfigById(Number(idVal), { includeSecret: true }) : null;
      const inputKey = document.getElementById('ai-cfg-apikey').value.trim();
      res = await probeBrowserDirectAi({
        provider: document.getElementById('ai-cfg-provider').value,
        baseUrl: document.getElementById('ai-cfg-baseurl').value.trim(),
        apiKey: inputKey || existing?.apiKey || ''
      }, 'models');
    } else {
      res = await apiJson('/api/ai/models', {
        id: idVal ? Number(idVal) : undefined,
        configId: idVal ? Number(idVal) : undefined,
        provider: document.getElementById('ai-cfg-provider').value,
        baseUrl: document.getElementById('ai-cfg-baseurl').value.trim(),
        apiKey: document.getElementById('ai-cfg-apikey').value.trim() || undefined
      });
    }
    const list = Array.isArray(res.models) ? res.models : [];
    state.fetchedModels = list;
    state.fetchedModelsFilter = '';
    document.getElementById('ai-fetched-models-filter').value = '';
    renderFetchedModelsList();
    if (list.length) {
      showToast(`已拉取 ${list.length} 个可用模型（${res.source === 'remote' ? '在线接口' : '预设推荐'}）`);
    } else {
      showToast(res.error || '未拉取到模型列表，请检查 Base URL 与 API Key');
    }
  } catch (err) {
    showToast(`拉取模型列表失败：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '拉取列表';
  }
}

/* ==========================================================================
   视图一：诚心起卦舞台
   ========================================================================== */

/**
 * 刷新历法折叠栏标题摘要，无需展开即可核对当前历法口径。
 * @returns {void}
 */
export function updateCalendarSummary() {
  const dtInput = document.getElementById('cal-datetime').value;
  const useTst = document.getElementById('cal-use-tst').checked;
  const lonVal = Number.parseFloat(document.getElementById('cal-longitude').value);
  const boundaryEl = document.querySelector('input[name="dayBoundary"]:checked');
  const timeText = dtInput ? dtInput.replace('T', ' ') : '现行时刻';
  const tstText = useTst ? `真太阳时(${(Number.isFinite(lonVal) ? lonVal : 120).toFixed(1)}°E)` : '标准时';
  const boundaryText = boundaryEl && boundaryEl.value === 'midnight_00' ? '00:00换日' : '23:00换日';
  document.getElementById('cal-summary-badge').textContent = `${timeText} · ${tstText} · ${boundaryText}`;
}

/**
 * 择定易学流派并联动更新流派说明、可用起卦方式、策略建议条与即时预览。
 * @param {'liuyao'|'meihua'|'zhouyi'} mode - 目标流派。
 * @returns {void}
 */
export function selectSchool(mode) {
  state.mode = mode;
  const cfg = SCHOOL_CONFIG[mode];
  document.querySelectorAll('.school-btn').forEach((btn) => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  document.getElementById('school-boundary-note').textContent = cfg.boundary;

  document.getElementById('method-tabs').innerHTML = cfg.methods
    .map((m) => `<button type="button" class="method-tab" role="tab" data-method="${m.id}">${m.label}</button>`)
    .join('');

  const stratDefaultMethod = state.activeStrategy?.config?.castingStrategy?.defaultMethodByMode?.[mode];
  const stillValid = cfg.methods.some((m) => m.id === state.method);
  const preferredMethod = stillValid
    ? state.method
    : cfg.methods.some((m) => m.id === stratDefaultMethod)
      ? stratDefaultMethod
      : cfg.methods[0].id;
  selectMethod(preferredMethod);
  updateCastInquiryHelpers();
  updateCastStrategyHint();
}

/**
 * 切换当前流派下的具体起卦方式，并同步右侧即时卦画预览。
 * @param {string} method - 起卦方式标识。
 * @returns {void}
 */
export function selectMethod(method) {
  state.method = method;
  document.querySelectorAll('.method-tab').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.method === method);
  });
  document.querySelectorAll('.method-stage').forEach((stage) => {
    stage.classList.toggle('is-active', stage.id === `stage-${method}`);
  });
  if (method === 'coins' || method === 'dayan') {
    state.stepLines = [];
    renderStepStageState();
  }
  renderLivePreview();
}

/**
 * 同步渲染逐爻起卦（三钱/大衍）的按钮文案、记录列表与进度提示。
 * @returns {void}
 */
export function renderStepStageState() {
  const count = state.stepLines.length;
  const nextPos = count + 1;

  const coinBtn = document.getElementById('btn-coin-step');
  const coinProgress = document.getElementById('coin-progress-text');
  const coinLog = document.getElementById('coin-step-log');
  if (count >= 6) {
    coinBtn.disabled = true;
    coinBtn.textContent = '六爻已全（点右侧排盘）';
    coinProgress.textContent = '六爻俱备，可立即排盘解卦';
  } else {
    coinBtn.disabled = false;
    coinBtn.textContent = `逐爻亲摇（第 ${nextPos} 爻）`;
    coinProgress.textContent = `待摇第 ${nextPos} 爻（${LINE_NAMES_ZH[count]}${count === 0 ? ' · 最底' : count === 5 ? ' · 最顶' : ''}）`;
  }
  coinLog.innerHTML = state.stepLines
    .map((step, i) => {
      const moving = step.value === 6 || step.value === 9;
      return `<li class="${moving ? 'is-moving' : ''}"><span><strong>${LINE_NAMES_ZH[i]}</strong> · ${escapeHtml(step.detail)}</span><span>${LINE_VALUE_LABELS[step.value]}</span></li>`;
    })
    .join('');

  const dayanBtn = document.getElementById('btn-dayan-step');
  const dayanProgress = document.getElementById('dayan-progress-text');
  const dayanLog = document.getElementById('dayan-step-log');
  if (count >= 6) {
    dayanBtn.disabled = true;
    dayanBtn.textContent = '十八变已成（点右侧排盘）';
    dayanProgress.textContent = '十有八变功成，六爻已定';
  } else {
    dayanBtn.disabled = false;
    dayanBtn.textContent = `分策三变（第 ${nextPos} 爻）`;
    dayanProgress.textContent = `第 ${nextPos} 爻待筮 · 虚一不用，存四十九策`;
  }
  dayanLog.innerHTML = state.stepLines
    .map((step, i) => {
      const moving = step.value === 6 || step.value === 9;
      return `<li class="${moving ? 'is-moving' : ''}"><span><strong>${LINE_NAMES_ZH[i]}</strong> · ${escapeHtml(step.detail)}</span><span>${LINE_VALUE_LABELS[step.value]}</span></li>`;
    })
    .join('');
}

/**
 * 渲染右侧「即时卦画」预览面板，同步展示已摇爻数或手动录爻状态。
 * @returns {void}
 */
export function renderLivePreview() {
  const previewEl = document.getElementById('live-hexagram-preview');
  const countEl = document.getElementById('preview-count');
  const finalizeWrap = document.getElementById('preview-finalize-wrap');

  if (state.method === 'manual') {
    countEl.textContent = '6 / 6 爻（手动）';
    previewEl.innerHTML = renderHexagramSvg({
      lineValues: state.manualLines,
      size: 'lg',
      showLabels: true,
      showArrow: true,
      interactive: false
    });
    finalizeWrap.classList.add('is-hidden');
    return;
  }

  if (state.method === 'time' || state.method === 'numbers' || state.method === 'text') {
    countEl.textContent = '梅花先天数';
    previewEl.innerHTML = renderHexagramSvg({
      lineValues: [null, null, null, null, null, null],
      size: 'md',
      showLabels: true,
      interactive: false
    }) + '<p class="box-hint" style="margin:8px 0 0;text-align:center;">梅花易数依先天八卦数直成上下卦与动爻，点击左侧主按钮即刻排盘。</p>';
    finalizeWrap.classList.add('is-hidden');
    return;
  }

  const values = Array.from({ length: 6 }, (_, i) => (state.stepLines[i] ? state.stepLines[i].value : null));
  countEl.textContent = `${state.stepLines.length} / 6 爻`;
  previewEl.innerHTML = renderHexagramSvg({
    lineValues: values,
    size: 'lg',
    showLabels: true,
    showArrow: true,
    interactive: false
  });
  finalizeWrap.classList.toggle('is-hidden', state.stepLines.length !== 6);
}

/**
 * 渲染三枚古铜钱并按需播放翻转动画。
 * @param {string[]} faces - 长度 3 的正反面数组（'背'|'字'|'待'）。
 * @param {boolean} animate - 是否播放翻转动画。
 * @returns {void}
 */
export function renderCoinTray(faces, animate) {
  document.getElementById('coin-tray').innerHTML = faces
    .map((face, idx) => (
      `<div class="coin-item">`
      + `<div class="coin-svg-wrap${animate ? ' is-tossing' : ''}" style="animation-delay:${idx * 65}ms">${renderBronzeCoinSvg(face)}</div>`
      + `<span class="coin-caption">${face === '待' ? `第 ${idx + 1} 钱` : face === '背' ? '背（阳·三）' : '字（阴·二）'}</span>`
      + `</div>`
    ))
    .join('');
}

/**
 * 执行单爻三钱投掷或大衍三变推演（兼容后端接口与纯浏览器离线引擎）。
 * @param {'coins'|'dayan'} method - 单步起卦法。
 * @returns {Promise<void>}
 */
export async function handleStepCast(method) {
  if (state.stepLines.length >= 6) return;
  const linePosition = state.stepLines.length + 1;

  try {
    const step = isBrowserStorageMode()
      ? castOfflineSingleStep(method, linePosition)
      : await apiJson('/api/cast-step', { method, linePosition });
    const value = step.value;

    if (method === 'coins') {
      const faces = step.coins;
      renderCoinTray(faces, true);
      document.getElementById('coin-last-result').textContent = `${LINE_NAMES_ZH[linePosition - 1]}：${faces.join(' · ')}（${step.ancientName}）→ ${LINE_VALUE_LABELS[value]}`;
      state.stepLines.push({ value, detail: `${faces.join(' ')}（${step.ancientName}）` });
    } else {
      const changesHtml = step.changes.map((ch) => {
        const pLeft = Math.round((ch.left / ch.startStalks) * 100);
        const pRight = Math.max(0, 100 - pLeft);
        return `<div class="dayan-change-card">`
          + `<div class="dayan-change-title">第 ${ch.round} 变（始 ${ch.startStalks} 策）</div>`
          + `<div>分二：左 ${ch.left} · 右 ${ch.right}</div>`
          + `<div class="dayan-stalk-bar"><span class="bar-left" style="width:${pLeft}%"></span><span class="bar-right" style="width:${pRight}%"></span></div>`
          + `<div>去 ${ch.removed}，余 ${ch.remaining} 策</div>`
          + `</div>`;
      }).join('');
      document.getElementById('dayan-changes-view').innerHTML = changesHtml;
      const summary = `三变余 ${step.remainingStalks} 策 ÷ 4 = ${value}（${step.name}）`;
      document.getElementById('dayan-last-result').textContent = `${LINE_NAMES_ZH[linePosition - 1]}：${summary}`;
      state.stepLines.push({ value, detail: summary });
    }

    renderStepStageState();
    renderLivePreview();
  } catch (err) {
    showToast(`单爻起卦失败：${err.message}`);
  }
}

/**
 * 渲染手动录爻 6 行控件（自上而下排布，底层索引 0=初爻至 5=上爻，带防录反回显）。
 * @returns {void}
 */
export function renderManualRows() {
  const choices = [
    { val: 7, label: '少阳 7 (—)', moving: false },
    { val: 8, label: '少阴 8 (--)', moving: false },
    { val: 9, label: '老阳 9 (○)', moving: true },
    { val: 6, label: '老阴 6 (×)', moving: true }
  ];
  const rowsHtml = [];
  for (let idx = 5; idx >= 0; idx -= 1) {
    const tag = idx === 5 ? '（顶）' : idx === 0 ? '（底）' : '';
    rowsHtml.push(
      `<div class="manual-row">`
      + `<span class="manual-pos">${LINE_NAMES_ZH[idx]}${tag}</span>`
      + `<div class="manual-choices">`
      + choices.map((c) => (
        `<button type="button" class="manual-choice${c.moving ? ' is-moving-choice' : ''}${state.manualLines[idx] === c.val ? ' is-selected' : ''}" data-idx="${idx}" data-val="${c.val}">${c.label}</button>`
      )).join('')
      + `</div></div>`
    );
  }
  document.getElementById('manual-rows').innerHTML = rowsHtml.join('');
  document.getElementById('manual-echo').textContent = `防录反自下而上确认（初爻→上爻）：[${state.manualLines.join(', ')}]`;
}

/**
 * 提交起卦与排盘请求（POST /api/divine），持久化入 SQLite 并进入工作台；若勾选「排盘后自动 AI 解卦」则立即触发流式解卦。
 * @param {object} [extra] - 附加起卦参数（如 method、lines）。
 * @returns {Promise<void>}
 */
export async function submitDivine(extra = {}) {
  const dtInput = document.getElementById('cal-datetime').value;
  const lonVal = Number.parseFloat(document.getElementById('cal-longitude').value);
  const boundaryEl = document.querySelector('input[name="dayBoundary"]:checked');
  const question = document.getElementById('question-input').value.trim();
  const customCategoryName = document.getElementById('custom-category-name')?.value?.trim() || state.customCategoryName || '';
  const customPrimaryYongshen = document.getElementById('custom-primary-yongshen')?.value || state.customPrimaryYongshen || '';
  const subjectRole = document.getElementById('cast-subject-role')?.value || state.subjectRole || 'self';
  const illnessDuration = document.getElementById('cast-illness-duration')?.value || state.illnessDuration || '';

  const body = {
    mode: state.mode,
    method: extra.method || state.method,
    question: question || '综合运势与事态研判',
    category: state.category === 'auto' ? '' : state.category,
    ...(state.category === 'custom' ? { customCategoryName, customPrimaryYongshen } : {}),
    ...(state.mode === 'liuyao' && subjectRole && subjectRole !== 'self' ? { subjectRole } : {}),
    ...(state.mode === 'liuyao' && illnessDuration ? { illnessDuration } : {}),
    datetime: dtInput ? `${dtInput}:00+08:00` : undefined,
    longitude: Number.isFinite(lonVal) ? lonVal : 120,
    useTrueSolarTime: document.getElementById('cal-use-tst').checked,
    dayBoundary: boundaryEl ? boundaryEl.value : 'zi_23',
    ...extra
  };

  if (body.method === 'numbers') {
    const n1 = Number.parseInt(document.getElementById('meihua-num-1').value, 10);
    const n2 = Number.parseInt(document.getElementById('meihua-num-2').value, 10);
    const n3Raw = document.getElementById('meihua-num-3').value.trim();
    if (!Number.isFinite(n1) || !Number.isFinite(n2) || n1 < 1 || n2 < 1) {
      showToast('请输入有效的正整数用于报数起卦');
      return;
    }
    body.numbers = n3Raw ? [n1, n2, Number.parseInt(n3Raw, 10)] : [n1, n2];
    body.externalOmen = document.getElementById('omen-numbers').value.trim() || undefined;
  } else if (body.method === 'text') {
    const textVal = document.getElementById('meihua-text-input').value.trim();
    if (!textVal) {
      showToast('请输入用于起卦的汉字或词句');
      return;
    }
    body.text = textVal;
    body.externalOmen = document.getElementById('omen-text').value.trim() || undefined;
  } else if (body.method === 'time') {
    body.externalOmen = document.getElementById('omen-time').value.trim() || undefined;
  }

  try {
    let chart;
    let offlineDegraded = false;
    if (isBrowserStorageMode()) {
      const activeStrat = state.activeStrategy || await state.localClient.getActiveStrategy();
      chart = await divineOffline({ ...body, strategy: activeStrat });
      await state.localClient.saveReading(chart, activeStrat?.id ?? 1);
    } else {
      try {
        chart = await apiJson('/api/divine', body);
      } catch (err) {
        if (!err.isNetworkError) throw err;
        const activeStrat = state.activeStrategy || await state.localClient.getActiveStrategy();
        chart = await divineOffline({ ...body, strategy: activeStrat });
        await state.localClient.saveReading(chart, activeStrat?.id ?? 1);
        state.storagePrefs = saveStoragePrefs({ pendingSyncCount: Number(state.storagePrefs.pendingSyncCount || 0) + 1 });
        offlineDegraded = true;
        updateConnectionStatusUi();
      }
    }
    state.currentChart = chart;
    state.currentInterpretations = [];
    state.currentVerification = null;
    state.scriptureTab = 'ben';
    state.lockedHighlightLines = [];
    renderWorkbench(chart);
    switchView('workbench');

    const bianSuffix = chart.hexagrams.bian && chart.hexagrams.bian.number !== chart.hexagrams.ben.number
      ? ` 之 ${chart.hexagrams.bian.fullName}`
      : '';
    showToast(offlineDegraded
      ? `离线暂存原盘（待同步 ${state.storagePrefs.pendingSyncCount} 条）：${chart.hexagrams.ben.fullName}${bianSuffix}`
      : `已排定原盘并存入${getStorageLabel()}：${chart.hexagrams.ben.fullName}${bianSuffix}`);
    if (!offlineDegraded) scheduleAutoSync('divine');

    if (document.getElementById('cast-auto-ai').checked) {
      switchWorkbenchTab('ai');
      runAiInterpretation({ allowLocalFallback: !state.aiStatus.configured });
    }
  } catch (err) {
    showToast(`排盘失败：${err.message}`);
  }
}

/* ==========================================================================
   视图二：左盘粘性固定 + 右断四子页签工作台
   ========================================================================== */

/**
 * 渲染完整「排盘解卦」工作台（顶部时空与快捷条 + 左盘粘性三卦与专派盘面 + 右断四子页签与双向联动）。
 * @param {object} chart - 完整卦盘对象。
 * @returns {void}
 */
export function renderWorkbench(chart) {
  document.getElementById('workbench-empty').classList.add('is-hidden');
  document.getElementById('workbench-active').classList.remove('is-hidden');

  const pill = document.getElementById('active-chart-pill');
  pill.classList.remove('is-hidden');
  document.getElementById('active-chart-pill-text').textContent = `${SCHOOL_CONFIG[chart.mode].shortName} · ${chart.hexagrams.ben.fullName}`;

  const cal = chart.calendar;
  const hex = chart.hexagrams;
  const schoolCfg = SCHOOL_CONFIG[chart.mode];
  const catName = chart.category?.name || chart.category || '综合';
  const lunarStr = `${cal.lunar.yearGanZhi}年 ${cal.lunar.isLeap ? '闰' : ''}${cal.lunar.monthName}${cal.lunar.dayName}`;
  const xunkongStr = cal.xunkong.join('');
  const lineValues = chart.casting.lines;
  const movingPositions = chart.casting.steps.filter((s) => s.isMoving).map((s) => s.position);
  const stratInfo = chart.strategy || { version: state.activeStrategy?.version || 1, name: state.activeStrategy?.name || '正统基线策略' };

  document.getElementById('spacetime-header-slot').innerHTML =
    `<div class="banner-tags">`
    + `<span class="school-pill">${escapeHtml(schoolCfg.name)}</span>`
    + `<span class="cat-pill">${escapeHtml(catName)}</span>`
    + `<span class="cat-pill">${escapeHtml(chart.casting.methodName)}</span>`
    + `<span class="strategy-mini-badge">v${escapeHtml(stratInfo.version)} · ${escapeHtml(stratInfo.name)}</span>`
    + `<span class="chart-id-code" title="一事不二占锁定编号">#${escapeHtml(chart.chartId)}</span>`
    + `</div>`
    + `<h2 class="banner-question">${escapeHtml(chart.question)}</h2>`;

  document.getElementById('spacetime-banner-pillars').innerHTML =
    `<div class="gz-pillars">`
    + `<span class="gz-pillar">${escapeHtml(cal.pillars.year.ganzhi)}年</span>`
    + `<span class="gz-pillar">${escapeHtml(cal.pillars.month.ganzhi)}月</span>`
    + `<span class="gz-pillar">${escapeHtml(cal.pillars.day.ganzhi)}日</span>`
    + `<span class="gz-pillar">${escapeHtml(cal.pillars.hour.ganzhi)}时</span>`
    + `</div>`
    + `<span class="gz-meta-item">公历：<strong>${escapeHtml(cal.civilTime.formatted)}</strong></span>`
    + (cal.trueSolar.enabled ? `<span class="gz-meta-item">真太阳时：<strong>${escapeHtml(cal.trueSolar.formatted)}</strong>（${escapeHtml(cal.trueSolar.longitude)}°E）</span>` : '')
    + `<span class="gz-meta-item">农历：<strong>${escapeHtml(lunarStr)}</strong></span>`
    + `<span class="gz-meta-item">节气/月建：<strong>${escapeHtml(cal.solarTerm.current)} · ${escapeHtml(cal.monthBranch)}月</strong></span>`
    + (chart.mode === 'liuyao'
      ? `<span class="gz-meta-item">旬空：<button type="button" class="rule-tag tone-warn" data-rule="旬空">${escapeHtml(xunkongStr)}空（${escapeHtml(cal.xun)}）</button></span>`
        + `<span class="gz-meta-item">月破：<button type="button" class="rule-tag tone-danger" data-rule="月破">${escapeHtml(cal.yuepo)}</button></span>`
      : '');

  const hasBian = Boolean(hex.bian && movingPositions.length > 0);
  const buildHexCard = (role, hObj, opts = {}) => {
    if (!hObj) {
      return `<div class="hex-card"><span class="hex-role">${role}</span><p class="box-hint">六爻皆静，无变卦</p></div>`;
    }
    const specialBadges = [];
    if (chart.mode === 'liuyao' && hObj.isLiuchong) {
      specialBadges.push('<button type="button" class="rule-tag tone-danger" data-rule="六冲卦">六冲卦</button>');
    }
    if (chart.mode === 'liuyao' && hObj.isLiuhe) {
      specialBadges.push('<button type="button" class="rule-tag tone-good" data-rule="六合卦">六合卦</button>');
    }
    if (opts.huSpecial) {
      specialBadges.push('<button type="button" class="rule-tag tone-ochre" data-rule="乾坤无互">乾坤无互·互变</button>');
    }
    const subText = chart.mode === 'liuyao'
      ? `${hObj.palace}宫(${hObj.palaceElement}) · ${hObj.palaceRank}`
      : `上${hObj.upperTrigram} 下${hObj.lowerTrigram}`;

    return `<div class="hex-card${opts.primary ? ' is-primary' : ''}">`
      + `<span class="hex-role">${role}</span>`
      + `<h3 class="hex-title">${escapeHtml(hObj.unicode)} ${escapeHtml(hObj.fullName)}</h3>`
      + `<span class="hex-sub">${escapeHtml(subText)}</span>`
      + renderHexagramSvg({
        binary: hObj.binary,
        lineValues: opts.useLineValues ? lineValues : [],
        movingPositions: opts.useLineValues ? movingPositions : [],
        size: 'md',
        showLabels: true,
        showArrow: Boolean(opts.useLineValues && hasBian),
        interactive: true
      })
      + (specialBadges.length ? `<div style="margin-top:5px;display:flex;gap:4px;flex-wrap:wrap;justify-content:center;">${specialBadges.join('')}</div>` : '')
      + `</div>`;
  };

  document.getElementById('hexagram-triad-panel').innerHTML =
    `<div class="box-header compact-header">`
    + `<h2 class="box-title">本 · 互 · 变 卦象图谱</h2>`
    + `<span class="box-hint">悬停/点击爻画与右侧联动高亮</span>`
    + `</div>`
    + `<div class="triad-row">`
    + buildHexCard('本卦（主象）', hex.ben, { primary: true, useLineValues: true })
    + buildHexCard('互卦（中程）', hex.hu, { huSpecial: Boolean(hex.huFromChanged) })
    + buildHexCard('变卦（之卦）', hasBian ? hex.bian : null)
    + `</div>`
    + (hex.huNote ? `<p class="boundary-note" style="margin-top:8px;">${escapeHtml(hex.huNote)}</p>` : '')
    + `<details class="cuo-zong-details">`
    + `<summary class="cuo-zong-summary">展开对照：错卦（阴阳全反）与 综卦（倒置观象）</summary>`
    + `<div class="cuo-zong-grid">`
    + buildHexCard('错卦（旁通对立）', hex.cuo)
    + buildHexCard('综卦（反覆易位）', hex.zong)
    + `</div></details>`;

  if (chart.mode === 'liuyao') {
    renderLiuyaoSection(chart);
  } else if (chart.mode === 'meihua') {
    renderMeihuaSection(chart);
  } else {
    renderZhouyiSection(chart);
  }

  const boundaryText = chart[chart.mode].diagnosis.decisionBoundary;
  if (boundaryText) {
    document.querySelector('.ethics-footer').innerHTML = `<strong>文化研习与古礼边界：</strong>${escapeHtml(boundaryText.replace(/^【[^】]+】/, ''))}`;
  }

  renderAiReadingPanel();
  renderScripturesPanel(chart);
  renderQuickVerifyPanel();
  bindBidirectionalHighlight();
}

/**
 * 渲染工作台右侧「AI 宗师直解」子页签内容、现代模型参数微标、流式中止控制与历史对话。
 * @returns {void}
 */
export function renderAiReadingPanel() {
  if (!state.currentChart) return;
  const chart = state.currentChart;
  const strat = chart.strategy || state.activeStrategy || { version: 1, name: '正统基线策略' };
  const ai = state.aiStatus || {};
  const ctxShort = formatTokenShort(ai.contextWindow || 1048576);
  const reasonLbl = REASONING_LABELS[ai.reasoningEffort || 'auto'] || 'auto';
  const isManaged = Boolean(ai.isManaged || ai.source === 'managed');
  const quota = ai.managedQuota || state.managedQuota || null;
  const quotaTag = isManaged && quota && Number(quota.dailyLimit) > 0
    ? ` · 今日余 ${quota.remaining ?? 0}/${quota.dailyLimit} 次`
    : '';
  state.lastReadingHeaderKey = `${chart.chartId}|${strat.version || 1}|${Boolean(ai.configured)}|${isManaged}|${ai.model || ''}|${ctxShort}|${reasonLbl}|${quotaTag}|${isUserCustomAiAllowed()}`;

  document.getElementById('ai-reading-badges').innerHTML =
    `<span class="strategy-mini-badge">v${escapeHtml(strat.version || 1)} · ${escapeHtml(strat.name || '基线策略')}</span>`
    + (ai.configured
      ? (isManaged ? `<span class="rule-tag tone-info">统一托管</span>` : '')
        + `<span class="rule-tag tone-good">${escapeHtml(ai.model || ai.provider)}</span>`
        + `<span class="rule-tag tone-info">上下文 ${ctxShort}</span>`
        + `<span class="rule-tag tone-ochre">思考 ${reasonLbl}</span>`
        + (isManaged && quota && Number(quota.dailyLimit) > 0
          ? `<span class="rule-tag ${Number(quota.remaining) <= 0 ? 'tone-danger' : 'tone-ochre'}">今日剩余 ${escapeHtml(quota.remaining ?? 0)}/${escapeHtml(quota.dailyLimit)} 次</span>`
          : '')
      : `<span class="rule-tag tone-warn">${isUserCustomAiAllowed() ? '外部 AI 未配置（点右上角配置模型，或先用本地策略推演）' : '管理员暂未开放托管通道（可先用本地策略推演）'}</span>`);

  const btnInterpret = document.getElementById('btn-ai-interpret');
  const btnStop = document.getElementById('btn-ai-stop');
  const btnLocal = document.getElementById('btn-ai-local-fallback');
  const btnFollowup = document.getElementById('btn-ai-followup');

  btnInterpret.disabled = state.aiStreaming;
  btnLocal.disabled = state.aiStreaming;
  btnFollowup.disabled = state.aiStreaming;
  btnStop.classList.toggle('is-hidden', !state.aiStreaming);
  btnInterpret.textContent = state.aiStreaming
    ? 'AI 正在流式推演中…'
    : state.currentInterpretations.length ? '重新 AI 深度解卦' : 'AI 深度解卦';

  document.querySelectorAll('#ai-quick-prompts .quick-prompt-chip').forEach((chip) => {
    chip.disabled = state.aiStreaming;
  });

  const threadEl = document.getElementById('ai-chat-thread');
  if (!state.currentInterpretations.length) {
    threadEl.innerHTML =
      `<div class="ai-empty-hint">`
      + `尚未生成 AI 深度解卦。点击上方<strong>「AI 深度解卦」</strong>将基于左侧确定性原盘、古籍证据链与当前策略（v${escapeHtml(strat.version || 1)}）流式直出结构化断语；`
      + `所有追问严守「一事不二占」并自动持久保存。`
      + `</div>`;
    return;
  }

  threadEl.innerHTML = state.currentInterpretations.map((msg, idx) => {
    const isUser = msg.role === 'user';
    const timeStr = msg.createdAt ? String(msg.createdAt).slice(0, 19).replace('T', ' ') : '';
    const modelLabel = isUser
      ? '同盘追问（一事不二占）'
      : `AI 宗师直解 · ${msg.model || msg.providerName || '策略引擎'}${msg.strategyVersionId ? ` · 策略#${msg.strategyVersionId}` : ''}`;
    return `<article class="ai-msg-card ${isUser ? 'is-user' : 'is-assistant'}">`
      + `<div class="ai-msg-meta">`
      + `<span class="ai-msg-role">${escapeHtml(modelLabel)}</span>`
      + `<div class="ai-msg-meta-right">`
      + `<span>${escapeHtml(timeStr)}</span>`
      + (!isUser ? `<button type="button" class="btn-copy-ai-msg" data-copy-ai-idx="${idx}" aria-label="复制此段 AI 解卦内容" title="复制此段 Markdown">复制此段</button>` : '')
      + `</div>`
      + `</div>`
      + (isUser
        ? `<div>${escapeHtml(msg.content)}</div>`
        : `<div class="md-body">${renderSafeMarkdown(msg.content)}</div>`)
      + `</article>`;
  }).join('');
}

/**
 * 调用 POST /api/ai/interpret 执行 SSE 流式或本地兜底解卦与同盘追问，支持 AbortController 实时停止生成。
 * @param {object} [options] - 解卦选项。
 * @param {string} [options.followUpQuestion] - 同盘追问内容。
 * @param {boolean} [options.allowLocalFallback=false] - 无外部 AI 时是否允许本地策略推演。
 * @returns {Promise<void>}
 */
export async function runAiInterpretation({ followUpQuestion = '', allowLocalFallback = false } = {}) {
  if (!state.currentChart || state.aiStreaming) return;
  const chart = state.currentChart;
  const trimmedQ = followUpQuestion.trim();

  state.aiStreaming = true;
  state.aiUserAborted = false;
  state.aiAbortController = new AbortController();
  renderAiReadingPanel();

  const threadEl = document.getElementById('ai-chat-thread');
  if (!state.currentInterpretations.length) threadEl.innerHTML = '';

  if (trimmedQ) {
    const userNode = document.createElement('article');
    userNode.className = 'ai-msg-card is-user';
    userNode.innerHTML = `<div class="ai-msg-meta"><span class="ai-msg-role">同盘追问（一事不二占）</span><span>发送中</span></div><div>${escapeHtml(trimmedQ)}</div>`;
    threadEl.appendChild(userNode);
  }

  const streamCard = document.createElement('article');
  streamCard.className = 'ai-msg-card is-assistant is-streaming';
  streamCard.innerHTML =
    `<div class="ai-msg-meta"><span class="ai-msg-role"><span class="ai-stream-pulse" aria-hidden="true"></span><span id="ai-stream-role">AI 宗师直解 · 连接推演中…</span></span><span id="ai-stream-status">SSE 流式接收</span></div>`
    + `<div class="md-body" id="ai-stream-body"><span class="ai-streaming-cursor"></span></div>`;
  threadEl.appendChild(streamCard);
  threadEl.scrollTop = threadEl.scrollHeight;

  const streamRoleEl = streamCard.querySelector('#ai-stream-role');
  const streamStatusEl = streamCard.querySelector('#ai-stream-status');
  const streamBodyEl = streamCard.querySelector('#ai-stream-body');
  let accumulated = '';

  try {
    if (isBrowserStorageMode()) {
      const strat = state.activeStrategy || await state.localClient.getActiveStrategy();
      const activeCfg = await state.localClient.getActiveAiConfig({ includeSecret: true });
      const preset = activeCfg ? OFFLINE_PROVIDER_PRESETS.find((p) => p.id === activeCfg.provider) : null;
      const canDirectAi = Boolean(!allowLocalFallback && activeCfg && activeCfg.provider !== 'local-rule' && (!preset?.requiresApiKey || activeCfg.apiKey));

      if (trimmedQ) {
        await state.localClient.saveInterpretation({
          chartId: chart.chartId,
          role: 'user',
          content: trimmedQ,
          strategyVersionId: strat?.id ?? 1
        });
      }

      if (canDirectAi) {
        streamRoleEl.textContent = `AI 宗师直解 · ${activeCfg.model} · 浏览器直连`;
        streamStatusEl.textContent = '直连流式推演中';
        const out = await streamBrowserDirectAi(activeCfg, chart, strat, {
          history: state.currentInterpretations,
          followUpQuestion: trimmedQ,
          signal: state.aiAbortController.signal,
          onDelta: (chunk) => {
            accumulated += chunk;
            streamBodyEl.innerHTML = `${renderSafeMarkdown(accumulated)}<span class="ai-streaming-cursor"></span>`;
            threadEl.scrollTop = threadEl.scrollHeight;
          }
        });
        await state.localClient.saveInterpretation({
          chartId: chart.chartId,
          role: 'assistant',
          content: out.text,
          providerName: activeCfg.provider,
          model: activeCfg.model,
          strategyVersionId: strat?.id ?? 1
        });
        state.currentInterpretations = await state.localClient.listInterpretations(chart.chartId);
        showToast(`AI 解卦已完成（${out.latencyMs} ms）并已保存`);
      } else {
        streamRoleEl.textContent = `本地策略规则引擎 · v${strat?.version ?? 1}`;
        streamStatusEl.textContent = '离线推演';
        accumulated = buildOfflineLocalInterpretation(chart, strat, { followUpQuestion: trimmedQ });
        streamBodyEl.innerHTML = renderSafeMarkdown(accumulated);
        await state.localClient.saveInterpretation({
          chartId: chart.chartId,
          role: 'assistant',
          content: accumulated,
          providerName: 'local-rule',
          model: 'offline-classical-engine',
          strategyVersionId: strat?.id ?? 1
        });
        state.currentInterpretations = await state.localClient.listInterpretations(chart.chartId);
        showToast('已完成本地策略推演并已保存');
      }
      if (trimmedQ) document.getElementById('ai-followup-input').value = '';
      scheduleAutoSync('ai-interpret');
      return;
    }

    const reqHeaders = { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' };
    if (state.storagePrefs.token && !state.serverSyncState?.connected && (!state.storagePrefs.accountServer || state.storagePrefs.accountServer === window.location.origin)) {
      reqHeaders.Authorization = `Bearer ${state.storagePrefs.token}`;
    }
    const activeCfg = state.aiConfigs.find((c) => c.isActive);
    const useRemoteManaged = Boolean(activeCfg?.remoteManaged || state.aiStatus?.remoteManaged);
    const res = await fetch('/api/ai/interpret', {
      method: 'POST',
      headers: reqHeaders,
      credentials: 'same-origin',
      signal: state.aiAbortController.signal,
      body: JSON.stringify({
        chartId: chart.chartId,
        chart,
        followUpQuestion: trimmedQ || undefined,
        stream: true,
        allowLocalFallback,
        remoteManaged: useRemoteManaged || undefined
      })
    });

    const contentType = res.headers.get('content-type') || '';
    if (!res.ok) {
      const errJson = contentType.includes('application/json') ? await res.json() : {};
      if (res.status === 429 && errJson.code === 'MANAGED_AI_QUOTA_EXCEEDED') {
        if (errJson.quota) state.managedQuota = errJson.quota;
        loadAiConfigs().catch(() => {});
        const lim = errJson.quota?.dailyLimit ?? '';
        const used = errJson.quota?.usedToday ?? '';
        const fallbackTip = isUserCustomAiAllowed() ? '，或点击右上角配置个人 AI 模型继续解卦' : '';
        throw new Error(errJson.error || `今日统一托管 AI 额度已用完（${used}/${lim} 次），请明日再试${fallbackTip}`);
      }
      if (res.status === 429) {
        const waitSec = Number.parseInt(res.headers.get('retry-after') || '', 10) || Number(errJson.retryAfterSec || 10);
        throw new Error(notifyRateLimit(waitSec));
      }
      if (res.status === 401) {
        handleAuthExpiredSession();
        throw new Error('登录凭证已失效，本机记录已保留，请重新登录');
      }
      throw new Error(errJson.error || `AI 解卦失败（HTTP ${res.status}）`);
    }

    if (contentType.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let donePayload = null;

      while (true) {
        const { value, done } = await reader.read();
        if (value) buffer += decoder.decode(value, { stream: !done });

        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx >= 0) {
          const frame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          let eventName = 'message';
          const dataLines = [];
          frame.split(/\r?\n/).forEach((line) => {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          });

          if (dataLines.length) {
            const payload = JSON.parse(dataLines.join('\n'));
            if (eventName === 'meta') {
              const modelName = payload.aiStatus?.model || payload.model || payload.provider || (allowLocalFallback ? '本地策略规则引擎' : 'AI 模型');
              const ctxTag = payload.contextWindow || payload.aiStatus?.contextWindow
                ? ` · ${formatTokenShort(payload.contextWindow || payload.aiStatus?.contextWindow)}`
                : '';
              const verNum = payload.strategy?.version;
              streamRoleEl.textContent = `AI 宗师直解 · ${modelName}${ctxTag}${verNum ? ` · v${verNum}` : ''}`;
              streamStatusEl.textContent = (payload.usedFallback || payload.aiStatus?.isLocalRule || (!payload.aiStatus?.configured && allowLocalFallback))
                ? '本地策略推演'
                : '流式推演中';
            } else if (eventName === 'delta') {
              accumulated += payload.text ?? payload.delta ?? '';
              streamBodyEl.innerHTML = `${renderSafeMarkdown(accumulated)}<span class="ai-streaming-cursor"></span>`;
              threadEl.scrollTop = threadEl.scrollHeight;
            } else if (eventName === 'done') {
              donePayload = payload;
            } else if (eventName === 'error') {
              throw new Error(payload.error || 'AI 流式输出中断');
            }
          }
          sepIdx = buffer.indexOf('\n\n');
        }
        if (done) break;
      }

      if (donePayload && Array.isArray(donePayload.history)) {
        state.currentInterpretations = donePayload.history;
      } else if (accumulated) {
        if (trimmedQ) state.currentInterpretations.push({ role: 'user', content: trimmedQ, createdAt: new Date().toISOString() });
        state.currentInterpretations.push({
          role: 'assistant',
          content: accumulated,
          model: donePayload?.model || state.aiStatus.model || 'AI',
          providerName: donePayload?.provider || state.aiStatus.provider || '',
          createdAt: new Date().toISOString()
        });
      }
      const latencyNote = donePayload?.latencyMs ? `（${donePayload.latencyMs} ms）` : '';
      showToast(donePayload?.usedFallback ? '已完成本地策略规则深度推演并已保存' : `AI 深度解卦已完成并已保存${latencyNote}`);
    } else {
      const data = await res.json();
      if (Array.isArray(data.history)) {
        state.currentInterpretations = data.history;
      } else {
        if (trimmedQ) state.currentInterpretations.push({ role: 'user', content: trimmedQ, createdAt: new Date().toISOString() });
        const interpContent = typeof data.interpretation === 'object' && data.interpretation
          ? data.interpretation.content
          : (data.interpretation || '');
        state.currentInterpretations.push({
          role: 'assistant',
          content: interpContent,
          model: data.model || '',
          providerName: data.provider || '',
          createdAt: new Date().toISOString()
        });
      }
      showToast(data.usedFallback ? '已完成本地策略规则推演' : 'AI 深度解卦已完成');
    }

    if (trimmedQ) document.getElementById('ai-followup-input').value = '';
    if (state.aiStatus?.isManaged || state.aiStatus?.source === 'managed') {
      loadAiConfigs().catch(() => {});
    }
    scheduleAutoSync('ai-interpret');
  } catch (err) {
    if (state.aiUserAborted || err.name === 'AbortError') {
      if (accumulated) {
        if (trimmedQ) state.currentInterpretations.push({ role: 'user', content: trimmedQ, createdAt: new Date().toISOString() });
        state.currentInterpretations.push({
          role: 'assistant',
          content: `${accumulated}\n\n> *（已手动停止生成）*`,
          model: state.aiStatus.model || 'AI',
          createdAt: new Date().toISOString()
        });
      }
      showToast('已停止 AI 生成');
    } else {
      streamCard.remove();
      showToast(`解卦提示：${err.message}`);
    }
  } finally {
    state.aiStreaming = false;
    state.aiAbortController = null;
    state.aiUserAborted = false;
    renderAiReadingPanel();
  }
}

/**
 * 构建结构化验卦反馈表单 HTML（复用于工作台快捷验卦、卦簿右侧详情与管理后台数据稽核）。
 * @param {string} chartId - 对应卦盘唯一编号。
 * @param {object|null} verification - 已有验卦反馈对象。
 * @param {string} [adminOwnerId=''] - 若非空则表示管理员代编辑目标用户卦录。
 * @param {string} [mode=''] - 当前卦盘所属流派（liuyao / meihua / zhouyi），用于按流派筛选专属验卦标签。
 * @returns {string} 验卦表单 HTML 字符串。
 */
export function buildVerifyFormHtml(chartId, verification, adminOwnerId = '', mode = '') {
  const v = verification || {};
  const outcome = v.outcome || 'pending';
  const selectedTags = new Set(Array.isArray(v.feedbackTags) ? v.feedbackTags : []);
  let timingMatch = v.timingMatch || 'na';
  if (timingMatch === 'na') {
    if (selectedTags.has('应期偏晚')) timingMatch = 'late';
    else if (selectedTags.has('应期偏早')) timingMatch = 'early';
    else if (selectedTags.has('应期准确')) timingMatch = 'exact';
  }
  const modeTagsMap = state.meta.feedbackTagsByMode || FEEDBACK_TAGS_BY_MODE;
  const rawBaseTags = (mode && Array.isArray(modeTagsMap[mode]) && modeTagsMap[mode].length)
    ? modeTagsMap[mode]
    : (state.meta.feedbackTags.length ? state.meta.feedbackTags : DEFAULT_FEEDBACK_TAGS);
  const baseTags = rawBaseTags.filter((t) => !REDUNDANT_TIMING_TAGS.has(t));
  const allTags = [...baseTags, ...[...selectedTags].filter((t) => !baseTags.includes(t) && !REDUNDANT_TIMING_TAGS.has(t))];
  const tagGuide = state.meta.feedbackTagGuide || FEEDBACK_TAG_GUIDE;
  const modeLabel = SCHOOL_CONFIG[mode]?.shortName || '通用';

  const knownTagSet = new Set([
    ...FEEDBACK_TAG_GROUPS.flatMap((g) => g.tags),
    ...FEEDBACK_ADVANCED_TAGS
  ]);
  const extraTags = allTags.filter((t) => !knownTagSet.has(t));
  const groupedDefs = [
    ...FEEDBACK_TAG_GROUPS.map((g, idx) => ({
      title: g.title,
      isAdvanced: false,
      tags: idx === FEEDBACK_TAG_GROUPS.length - 1
        ? [...g.tags.filter((t) => allTags.includes(t)), ...extraTags]
        : g.tags.filter((t) => allTags.includes(t))
    })),
    {
      title: '③ 进阶易学术语（小白可跳过）',
      isAdvanced: true,
      tags: FEEDBACK_ADVANCED_TAGS.filter((t) => allTags.includes(t))
    }
  ].filter((g) => g.tags.length > 0);

  const groupsHtml = groupedDefs.map((group) => {
    const chipsHtml = group.tags.map((tag) => {
      const tip = tagGuide[tag] || '';
      const sub = FEEDBACK_TAG_SUBTITLES[tag] || '其他反馈';
      const toneCls = POSITIVE_FEEDBACK_TAGS.has(tag) ? ' is-positive' : ' is-issue';
      const isSelected = selectedTags.has(tag);
      return `<button type="button" class="tag-toggle-chip${toneCls}${isSelected ? ' is-selected' : ''}" data-feedback-tag="${escapeHtml(tag)}" aria-pressed="${isSelected ? 'true' : 'false'}"${tip ? ` title="${escapeHtml(tip)}"` : ''}>`
        + `<span class="tag-chip-name">${escapeHtml(tag)}</span>`
        + `<span class="tag-chip-sub">${escapeHtml(sub)}</span>`
        + `</button>`;
    }).join('');
    if (group.isAdvanced) {
      const advSelectedCount = group.tags.filter((t) => selectedTags.has(t)).length;
      return `<details class="feedback-advanced-details"${advSelectedCount > 0 ? ' open' : ''}>`
        + `<summary>${escapeHtml(group.title)}<span class="feedback-adv-count${advSelectedCount > 0 ? '' : ' is-hidden'}">${advSelectedCount > 0 ? `已选 ${advSelectedCount} 项` : ''}</span></summary>`
        + `<div class="feedback-tag-grid">${chipsHtml}</div>`
        + `</details>`;
    }
    return `<div class="feedback-group">`
      + `<div class="feedback-group-title">${escapeHtml(group.title)}</div>`
      + `<div class="feedback-tag-grid">${chipsHtml}</div>`
      + `</div>`;
  }).join('');

  const ownerAttr = adminOwnerId ? ` data-verify-owner="${escapeHtml(adminOwnerId)}"` : '';

  return `<div class="verify-form-box" data-verify-chart="${escapeHtml(chartId)}"${ownerAttr} data-verify-mode="${escapeHtml(mode)}">`
    + `<div class="verify-row-top">`
    + `<div class="field-group" style="margin:0;">`
    + `<label class="field-label">应验结论</label>`
    + `<select class="select-input vf-outcome">`
    + Object.entries(OUTCOME_LABELS).map(([k, lbl]) => `<option value="${k}"${outcome === k ? ' selected' : ''}>${lbl}</option>`).join('')
    + `</select>`
    + `</div>`
    + `<div class="field-group" style="margin:0;">`
    + `<label class="field-label">应期对照</label>`
    + `<select class="select-input vf-timing">`
    + Object.entries(TIMING_LABELS).map(([k, lbl]) => `<option value="${k}"${timingMatch === k ? ' selected' : ''}>${lbl}</option>`).join('')
    + `</select>`
    + `</div>`
    + `</div>`
    + `<div class="field-group" style="margin-bottom:8px;">`
    + `<span class="field-label">反馈标签（${escapeHtml(modeLabel)} · 点按即选，不懂可跳过进阶组）</span>`
    + `<div class="feedback-groups">${groupsHtml}</div>`
    + `<div class="verify-tag-live-hint" aria-live="polite">点按上方任意标签，这里会显示白话说明</div>`
    + `<details class="verify-guide-details">`
    + `<summary>3 步小白验卦指南（不知道怎么填点这里）</summary>`
    + `<div class="verify-guide-body">`
    + `<ol class="verify-steps-list">`
    + `<li><strong>先选准不准与时间：</strong>结果对得上选「准确」；方向对但细节有出入选「部分应验」；主要结果没说准选「偏差」；还没出结果先留「待验证」。问了时间可顺手选「应期对照」。</li>`
    + `<li><strong>再点 1~3 个亮点或偏差标签：</strong>挑一眼看懂的短签点就行（如「细节很贴合」「结论太虚」），看不懂的「③ 进阶易学术语」整组直接跳过即可。</li>`
    + `<li><strong>最后写一句结果与时间：</strong>「实际发生事实」写清什么时候发生了什么（例：<em>10 月 12 日通知录用，比预期晚一周</em>）；「用户复盘」写给后续调整的建议即可。</li>`
    + `</ol>`
    + `</div>`
    + `</details>`
    + `</div>`
    + `<div class="verify-text-grid">`
    + `<div class="field-group" style="margin:0;">`
    + `<label class="field-label">实际发生事实</label>`
    + `<textarea class="textarea-input verify-textarea vf-actual" placeholder="记录现实最终走向与实际应验时间点">${escapeHtml(v.actualEvent || '')}</textarea>`
    + `</div>`
    + `<div class="field-group" style="margin:0;">`
    + `<label class="field-label">用户复盘与策略建议</label>`
    + `<textarea class="textarea-input verify-textarea vf-notes" placeholder="例：用神判断准确，但忽视了日破与旬空，应期推迟半月">${escapeHtml(v.userNotes || '')}</textarea>`
    + `</div>`
    + `</div>`
    + `<div class="verify-submit-row">`
    + `<span class="box-hint">${v.updatedAt ? `上次保存：${escapeHtml(String(v.updatedAt).slice(0, 19).replace('T', ' '))}` : '提交后立即保存并更新验卦统计'}</span>`
    + `<button type="button" class="btn-primary-sm btn-save-verify">保存验卦反馈</button>`
    + `</div>`
    + `<div class="vf-suggest-slot"></div>`
    + `</div>`;
}

/**
 * 渲染工作台右侧「快捷验卦」子页签内容与页签徽标。
 * @returns {void}
 */
export function renderQuickVerifyPanel() {
  if (!state.currentChart) return;
  const v = state.currentVerification;
  const outcome = v?.outcome || 'pending';
  const badgeText = OUTCOME_LABELS[outcome] || '待验证';

  const badge = document.getElementById('quick-verify-badge');
  badge.className = `verify-status-pill is-${outcome}`;
  badge.textContent = badgeText;

  const tabPill = document.getElementById('wb-verify-tab-pill');
  tabPill.className = `subtab-badge is-${outcome}`;
  tabPill.textContent = outcome === 'pending' ? '待验' : (OUTCOME_LABELS[outcome] || outcome);

  document.getElementById('quick-verify-body').innerHTML = buildVerifyFormHtml(state.currentChart.chartId, v, '', state.currentChart.mode || '');
}

/**
 * 收集结构化验卦表单字段并调用 PUT /api/readings/:chartId/verify 保存至 SQLite，同步更新工作台与卦簿主从双栏。
 * @param {HTMLElement} formBox - `.verify-form-box` 容器节点。
 * @param {string} chartId - 对应卦盘唯一编号。
 * @returns {Promise<void>}
 */
export async function submitVerificationForm(formBox, chartId) {
  const saveBtn = formBox.querySelector('.btn-save-verify');
  const outcome = formBox.querySelector('.vf-outcome').value;
  const accuracyScore = null;
  const timingMatch = formBox.querySelector('.vf-timing').value;
  const feedbackTags = [...formBox.querySelectorAll('.tag-toggle-chip.is-selected')].map((el) => el.dataset.feedbackTag);
  const actualEvent = formBox.querySelector('.vf-actual').value.trim();
  const userNotes = formBox.querySelector('.vf-notes').value.trim();

  const consistencyWarnings = [];
  if (outcome === 'pending' && (timingMatch !== 'na' || feedbackTags.length > 0)) {
    consistencyWarnings.push('当前结论为「待验证」（不会计入准确率统计），但您已填写应期对照或反馈标签。');
  }
  if (consistencyWarnings.length > 0) {
    const proceed = await showAppConfirm({
      title: '验卦口径一致性提醒',
      message: `${consistencyWarnings.join('\n')}\n是否仍按当前填写直接保存？`,
      confirmText: '仍要保存',
      cancelText: '返回调整'
    });
    if (!proceed) return;
  }

  saveBtn.disabled = true;
  saveBtn.textContent = '保存中…';

  try {
    const adminOwnerId = formBox.dataset.verifyOwner || '';
    let res;
    if (adminOwnerId) {
      res = await apiJson(
        `/api/admin/readings/${encodeURIComponent(chartId)}/verify`,
        { ownerId: adminOwnerId, outcome, accuracyScore, timingMatch, feedbackTags, actualEvent, userNotes },
        'PUT'
      );
      showToast('管理员已更新该条验卦记录');
      state.admin.expandedVerifyChartKey = null;
      await Promise.all([adminCtrl.loadAdminOverviewOnly(), adminCtrl.loadAdminReadings(), adminCtrl.loadAdminUsers()]);
      return;
    }

    let offlineDegraded = false;
    if (isBrowserStorageMode()) {
      const saved = await state.localClient.upsertVerification(chartId, { outcome, accuracyScore, timingMatch, feedbackTags, actualEvent, userNotes });
      const analytics = await state.localClient.getAnalytics();
      res = { verification: saved, suggestOptimize: analytics.suggestOptimize };
    } else {
      try {
        res = await apiJson(
          `/api/readings/${encodeURIComponent(chartId)}/verify`,
          { outcome, accuracyScore, timingMatch, feedbackTags, actualEvent, userNotes },
          'PUT'
        );
      } catch (err) {
        if (!err.isNetworkError) throw err;
        const saved = await state.localClient.upsertVerification(chartId, { outcome, accuracyScore, timingMatch, feedbackTags, actualEvent, userNotes });
        const analytics = await state.localClient.getAnalytics();
        state.storagePrefs = saveStoragePrefs({ pendingSyncCount: Number(state.storagePrefs.pendingSyncCount || 0) + 1 });
        offlineDegraded = true;
        updateConnectionStatusUi();
        res = { verification: saved, suggestOptimize: analytics.suggestOptimize };
      }
    }
    const savedV = res.verification || { outcome, accuracyScore, timingMatch, feedbackTags, actualEvent, userNotes };

    if (state.currentChart && state.currentChart.chartId === chartId) {
      state.currentVerification = savedV;
      renderQuickVerifyPanel();
    }

    const readingRow = state.readings.find((r) => r.chartId === chartId);
    if (readingRow) {
      readingRow.verification = savedV;
      renderLedgerMasterList();
    }

    const targetForm = formBox.isConnected
      ? formBox
      : document.querySelector('#quick-verify-body .verify-form-box');
    const hintSpan = targetForm?.querySelector('.verify-submit-row .box-hint');
    if (hintSpan && savedV.updatedAt) {
      hintSpan.textContent = `上次保存：${String(savedV.updatedAt).slice(0, 19).replace('T', ' ')}`;
    }

    const suggestSlot = targetForm?.querySelector('.vf-suggest-slot');
    if (suggestSlot && res.suggestOptimize) {
      suggestSlot.innerHTML =
        `<div class="suggest-optimize-banner">`
        + `<span>已积累足够有效验卦反馈信号，建议前往「策略演进」运行 AI 针对性校准优化。</span>`
        + `<button type="button" class="btn-primary-sm btn-jump-optimize">前往策略演进优化</button>`
        + `</div>`;
    } else if (suggestSlot) {
      suggestSlot.innerHTML = '';
    }
    showToast(offlineDegraded
      ? `离线暂存验卦反馈（待同步 ${state.storagePrefs.pendingSyncCount} 条）`
      : `验卦反馈已持久化写入${getStorageLabel()}`);
    if (!offlineDegraded) scheduleAutoSync('verify');
  } catch (err) {
    showToast(`保存验卦失败：${err.message}`);
  } finally {
    const activeSaveBtn = formBox.isConnected
      ? saveBtn
      : document.querySelector('#quick-verify-body .verify-form-box .btn-save-verify');
    if (activeSaveBtn) {
      activeSaveBtn.disabled = false;
      activeSaveBtn.textContent = '保存验卦反馈';
    }
  }
}

/**
 * 渲染京房纳甲六爻专属左侧排盘表与右侧总断/用神/应期区。
 * @param {object} chart - 完整盘面对象。
 * @returns {void}
 */
function renderLiuyaoSection(chart) {
  const ly = chart.liuyao;
  const diag = ly.diagnosis;
  const rowsHtml = [];

  for (let idx = ly.lines.length - 1; idx >= 0; idx -= 1) {
    const ln = ly.lines[idx];
    const isYang = ln.bit === '1';
    const shiYingHtml = ln.isShi
      ? '<button type="button" class="shiying-badge is-shi" data-rule="世爻">世</button>'
      : ln.isYing
        ? '<button type="button" class="shiying-badge" data-rule="应爻">应</button>'
        : '';

    const fuObj = ln.fushen;
    const fushenHtml = fuObj
      ? `<button type="button" class="rule-tag tone-ochre" data-rule="伏神" data-classic-note="${escapeHtml(`《卜筮正宗·飞伏神章》：伏神${fuObj.liuqin}${fuObj.ganzhi}${fuObj.element}（月${fuObj.monthStrength}），${fuObj.relationToFei}；出伏条件：${fuObj.emergenceTrigger}。`)}">${escapeHtml(fuObj.liuqin)}${escapeHtml(fuObj.branch)}${escapeHtml(fuObj.element)}</button>`
        + `<div style="font-size:0.7rem;color:var(--ink-muted);margin-top:2px;">${escapeHtml(fuObj.relationToFei)}</div>`
      : '<span style="color:var(--ink-muted);">—</span>';

    const changedBadges = ln.badges.filter((b) => b.code.startsWith('hua') || b.code.startsWith('huitou') || b.code === 'fuyin');
    const stateBadges = ln.badges.filter((b) => !b.code.startsWith('hua') && !b.code.startsWith('huitou') && b.code !== 'fuyin');

    const changedHtml = ln.isMoving && ln.changed
      ? `<div><span class="liuqin-text">${escapeHtml(ln.changed.liuqin)}</span><span class="ganzhi-text">${escapeHtml(ln.changed.ganzhi)}${escapeHtml(ln.changed.element)}</span></div>`
        + (changedBadges.length
          ? `<div class="rule-badges-cell" style="margin-top:3px;">${changedBadges.map((b) => `<button type="button" class="rule-tag tone-${escapeHtml(b.tone)}" data-rule="${escapeHtml(b.label)}" data-classic-note="${escapeHtml(b.classicNote)}">${escapeHtml(b.label)}</button>`).join('')}</div>`
          : '')
      : '<span style="color:var(--ink-muted);">—</span>';

    const mTone = ln.monthStrength === '旺' || ln.monthStrength === '相' ? 'tone-good' : 'tone-info';
    const statusTags = [
      `<button type="button" class="rule-tag ${mTone}" data-rule="${escapeHtml(ln.monthStrength)}">月${escapeHtml(ln.monthStrength)}</button>`,
      `<button type="button" class="rule-tag" data-rule="${escapeHtml(ln.dayChangsheng)}">日${escapeHtml(ln.dayChangsheng)}</button>`
    ];
    stateBadges.forEach((b) => {
      statusTags.push(`<button type="button" class="rule-tag tone-${escapeHtml(b.tone)}" data-rule="${escapeHtml(b.label)}" data-classic-note="${escapeHtml(b.classicNote)}">${escapeHtml(b.label)}</button>`);
    });

    rowsHtml.push(
      `<tr class="najia-row${ln.isMoving ? ' is-moving-row' : ''}" data-line-pos="${escapeHtml(ln.position)}">`
      + `<td class="god-cell" title="${escapeHtml(ln.liushenMeaning)}">${escapeHtml(ln.liushen)}</td>`
      + `<td class="fushen-cell">${fushenHtml}</td>`
      + `<td class="line-main-cell"><span class="liuqin-text">${escapeHtml(ln.liuqin)}</span><span class="ganzhi-text">${escapeHtml(ln.ganzhi)}${escapeHtml(ln.element)}</span>${shiYingHtml}</td>`
      + `<td class="yao-inline-cell">${renderInlineYaoSvg(isYang, ln.value)}</td>`
      + `<td class="line-changed-cell">${changedHtml}</td>`
      + `<td><div class="rule-badges-cell">${statusTags.join('')}</div></td>`
      + `</tr>`
    );
  }

  const globalBadges = [];
  if (ly.patterns.isLiuchong) globalBadges.push('<button type="button" class="rule-tag tone-danger" data-rule="六冲卦">本卦六冲</button>');
  if (ly.patterns.isLiuhe) globalBadges.push('<button type="button" class="rule-tag tone-good" data-rule="六合卦">本卦六合</button>');
  if (ly.patterns.chongHeTransition) globalBadges.push(`<button type="button" class="rule-tag tone-info" data-rule="六冲卦">${escapeHtml(ly.patterns.chongHeTransition)}</button>`);
  if (ly.patterns.isGuaFanyin) globalBadges.push('<button type="button" class="rule-tag tone-danger" data-rule="反吟">卦变反吟</button>');
  if (ly.patterns.isGuaFuyin) globalBadges.push('<button type="button" class="rule-tag tone-ochre" data-rule="伏吟">卦变伏吟</button>');
  if (ly.patterns.isDuFa) globalBadges.push(`<span class="cat-pill">独发：第${escapeHtml(ly.patterns.duFaPosition)}爻</span>`);
  if (ly.patterns.isDuJing) globalBadges.push(`<span class="cat-pill">独静：第${escapeHtml(ly.patterns.duJingPosition)}爻</span>`);
  ly.sanhe.forEach((sh) => {
    globalBadges.push(`<button type="button" class="rule-tag tone-info" data-rule="三合局" data-classic-note="${escapeHtml(sh.note)}">${escapeHtml(sh.branches.join(''))}三合${escapeHtml(sh.resultElement)}（${escapeHtml(sh.liuqin)}局·${escapeHtml(sh.type)}）</button>`);
  });

  document.getElementById('school-chart-panel').innerHTML =
    `<div class="box-header compact-header">`
    + `<h2 class="box-title">京房纳甲排盘表</h2>`
    + `<span class="box-hint">点击规则徽章查原典</span>`
    + `</div>`
    + `<div class="najia-table-wrap"><table class="najia-table">`
    + `<thead><tr><th>六神</th><th>伏神</th><th>本卦 · 六亲世应</th><th>卦画</th><th>变卦动变</th><th>月日旺衰 · 空破</th></tr></thead>`
    + `<tbody>${rowsHtml.join('')}</tbody>`
    + `</table></div>`
    + (globalBadges.length ? `<div class="chart-legend-strip"><span>全盘格局：</span>${globalBadges.join('')}</div>` : '');

  const evidenceHtml = diag.evidenceChain.map((ev) => {
    const posList = ev.highlightLines || [];
    const posAttr = posList.length ? ` data-lines="${escapeHtml(posList.join(','))}"` : '';
    const posBadge = posList.length ? `<span class="line-link-pill">联动 ${posList.map((p) => LINE_NAMES_ZH[p - 1]).join('·')}</span>` : '';
    return `<li class="evidence-item"${posAttr}>`
      + `<div class="evidence-head"><span class="evidence-label">${escapeHtml(ev.title)}</span>${posBadge}</div>`
      + `<div>${escapeHtml(ev.detail)}</div>`
      + (ev.source ? `<div class="box-hint" style="margin-top:3px;">据：${escapeHtml(ev.source)}</div>` : '')
      + `</li>`;
  }).join('');

  const factorsHtml = (diag.favorableFactors.length || diag.riskFactors.length)
    ? `<div class="factors-grid">`
      + `<div class="factor-box is-good"><strong>核心利好</strong><ul>${diag.favorableFactors.length ? diag.favorableFactors.map((f) => `<li>${escapeHtml(f)}</li>`).join('') : '<li>盘面显性生扶偏少，宜稳中求进</li>'}</ul></div>`
      + `<div class="factor-box is-risk"><strong>关键阻滞与风险</strong><ul>${diag.riskFactors.length ? diag.riskFactors.map((f) => `<li>${escapeHtml(f)}</li>`).join('') : '<li>暂无显著冲克破败之象</li>'}</ul></div>`
      + `</div>`
    : '';

  const appliedGuidelinesHtml = Array.isArray(diag.appliedGuidelines) && diag.appliedGuidelines.length
    ? `<div class="boundary-note" style="margin-top:10px;"><strong>本次生效策略经验准则：</strong>${diag.appliedGuidelines.map((g) => escapeHtml(typeof g === 'string' ? g : g.rule)).join('；')}</div>`
    : '';

  document.getElementById('verdict-panel').innerHTML =
    `<div class="box-header compact-header">`
    + `<h2 class="box-title">六爻总断与古籍证据链</h2>`
    + `<span class="box-hint">点击联动徽章高亮左侧爻位</span>`
    + `</div>`
    + `<div class="verdict-trend-row"><span class="trend-badge">${escapeHtml(diag.trend)}</span></div>`
    + `<div class="verdict-headline">${escapeHtml(diag.summary)}</div>`
    + factorsHtml
    + `<ul class="evidence-list">${evidenceHtml}</ul>`
    + appliedGuidelinesHtml;

  const ys = diag.yongshen;
  const formatLinePos = (arr, isFu) => (arr && arr.length ? `现于 ${arr.map((p) => LINE_NAMES_ZH[p - 1]).join('、')}${isFu ? '（伏神）' : ''}` : '卦中未现（查本宫伏神）');
  const ysCardsHtml = [
    { role: '用神（主事）', liuqin: ys.primaryRole, pos: ys.candidatePositions, isFu: ys.fromFushen },
    { role: '原神（生用）', liuqin: ys.yuanshen.liuqin, pos: ys.yuanshen.positions, isFu: false },
    { role: '忌神（克用）', liuqin: ys.jishen.liuqin, pos: ys.jishen.positions, isFu: false },
    { role: '仇神（助忌）', liuqin: ys.choushen.liuqin, pos: ys.choushen.positions, isFu: false }
  ].map((g) => (
    `<div class="ys-card"${g.pos.length ? ` data-lines="${escapeHtml(g.pos.join(','))}"` : ''}>`
    + `<div class="ys-role">${g.role} · ${escapeHtml(g.liuqin)}</div>`
    + `<div>${escapeHtml(formatLinePos(g.pos, g.isFu))}</div>`
    + `</div>`
  )).join('');

  const shenshaHtml = ly.shensha.map((s) => {
    const hitText = s.hitPositions.length ? `（入${s.hitPositions.map((p) => LINE_NAMES_ZH[p - 1]).join('、')}）` : '';
    return `<span class="cat-pill" title="${escapeHtml(s.meaning)}">${escapeHtml(s.name)}：${escapeHtml(s.branches.join('·'))}${escapeHtml(hitText)}</span>`;
  }).join('');

  document.getElementById('diagnostic-panel').innerHTML =
    `<div class="box-header compact-header"><h2 class="box-title">用神四神诊断与应期候选</h2><span class="box-hint">依《增删卜易》《黄金策》</span></div>`
    + `<p style="margin:0 0 9px;font-size:0.84rem;color:var(--ink-secondary);">${escapeHtml(ys.shiYingText)}</p>`
    + `<div class="yongshen-grid">${ysCardsHtml}</div>`
    + `<div class="timing-box"><h4>应期推演候选窗口</h4><ul class="timing-list">`
    + diag.yingqiCandidates.map((c) => `<li><strong>${escapeHtml(c.timingRule)}（${escapeHtml(c.branch)}）</strong>：${escapeHtml(c.explanation)} <span class="box-hint">· ${escapeHtml(c.source)}</span></li>`).join('')
    + `</ul></div>`
    + (diag.classicalCitations.length
      ? `<div class="maxims-block"><div class="field-label">本占类古籍原句参考</div>${diag.classicalCitations.map((m) => `<blockquote class="maxim-quote">${escapeHtml(m.text)}<span class="maxim-source">—— ${escapeHtml(m.source)}</span></blockquote>`).join('')}</div>`
      : '')
    + `<details class="cuo-zong-details"><summary class="cuo-zong-summary">辅参神煞（11 项速查，仅作象义佐证）</summary><div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;">${shenshaHtml}</div></details>`;
}

/**
 * 渲染梅花易数专属左侧体用生克图谱与右侧三段演变/应期区。
 * @param {object} chart - 完整盘面对象。
 * @returns {void}
 */
function renderMeihuaSection(chart) {
  const mh = chart.meihua;
  const diag = mh.diagnosis;
  const ti = mh.tiTrigram;
  const yong = mh.benYongTrigram;
  const stagesArr = [mh.stages.start, mh.stages.processLower, mh.stages.processUpper, mh.stages.outcome];

  const renderTrigramSummary = (tri, roleName, strengthText, cls) => (
    `<div class="trigram-card ${cls}">`
    + `<div class="trigram-card-head"><strong>${roleName}：${escapeHtml(tri.name)}卦（${escapeHtml(tri.nature)} · ${escapeHtml(tri.element)}）</strong><span class="trigram-big-sym">${escapeHtml(tri.symbol)}</span></div>`
    + `<div class="box-hint">先天数 ${escapeHtml(tri.xiantianNumber)} · 后天方位 ${escapeHtml(tri.directionHoutian)} · 卦气：${escapeHtml(strengthText)}</div>`
    + `</div>`
  );

  const flowHtml = stagesArr.map((st) => {
    const toneClass = st.tone === 'good' ? 'tone-good' : st.tone === 'danger' ? 'tone-danger' : st.tone === 'warn' ? 'tone-warn' : 'tone-info';
    return `<div class="stage-relation-card">`
      + `<div class="stage-relation-title">${escapeHtml(st.label)} · ${escapeHtml(st.hexagram)}</div>`
      + `<button type="button" class="rule-tag ${toneClass}" data-rule="体用生克">${escapeHtml(st.relation)} · ${escapeHtml(st.level)}</button>`
      + `<div style="font-size:0.78rem;color:var(--ink-secondary);margin-top:4px;">对卦「${escapeHtml(st.targetTrigram)}·${escapeHtml(st.targetElement)}」：${escapeHtml(st.meaning)}</div>`
      + `</div>`;
  }).join('');

  const leixiangItems = [
    { label: `体卦万物类象 · ${ti.name}(${ti.nature})`, t: ti },
    { label: `本用万物类象 · ${yong.name}(${yong.nature})`, t: yong }
  ].map(({ label, t }) => (
    `<div class="leixiang-item">`
    + `<strong>${escapeHtml(label)}</strong>`
    + `<div style="margin-top:3px;">性情：${escapeHtml(t.personality.slice(0, 4).join('、'))}</div>`
    + `<div>人物/身体：${escapeHtml(t.family)} · ${escapeHtml(t.body.slice(0, 4).join('、'))}</div>`
    + `<div>物象/色泽：${escapeHtml(t.objects.slice(0, 4).join('、'))} · ${escapeHtml(t.colors.slice(0, 3).join('、'))}</div>`
    + `</div>`
  )).join('');

  document.getElementById('school-chart-panel').innerHTML =
    `<div class="box-header compact-header"><h2 class="box-title">梅花体用生克与万物类象</h2><span class="box-hint">${mh.tiPosition === 'upper' ? '上体下用' : '下体上用'} · 动爻：${LINE_NAMES_ZH[mh.movingLine - 1]}</span></div>`
    + `<div class="meihua-tiyong-grid">`
    + renderTrigramSummary(ti, '体卦（静）', mh.seasonalQi.tiStrength, 'is-ti')
    + renderTrigramSummary(yong, '本用（动）', mh.seasonalQi.benYongStrength, 'is-yong')
    + `</div>`
    + `<div class="meihua-flow">${flowHtml}</div>`
    + `<div class="leixiang-grid">${leixiangItems}</div>`;

  const appliedGuidelinesHtml = Array.isArray(diag.appliedGuidelines) && diag.appliedGuidelines.length
    ? `<div class="boundary-note" style="margin-top:10px;"><strong>本次生效策略经验准则：</strong>${diag.appliedGuidelines.map((g) => escapeHtml(typeof g === 'string' ? g : g.rule)).join('；')}</div>`
    : '';

  document.getElementById('verdict-panel').innerHTML =
    `<div class="box-header compact-header"><h2 class="box-title">梅花体用总断与推理链</h2><span class="box-hint">点击联动高亮左侧卦画</span></div>`
    + `<div class="verdict-trend-row"><span class="trend-badge">${escapeHtml(diag.trend)}</span></div>`
    + `<div class="verdict-headline">${escapeHtml(diag.summary)}</div>`
    + `<ul class="evidence-list">`
    + diag.evidenceChain.map((ev) => {
      const posList = ev.highlightLines || [];
      return `<li class="evidence-item"${posList.length ? ` data-lines="${escapeHtml(posList.join(','))}"` : ''}>`
        + `<div class="evidence-head"><span class="evidence-label">${escapeHtml(ev.title)}</span>`
        + (posList.length ? `<span class="line-link-pill">联动 ${posList.map((p) => LINE_NAMES_ZH[p - 1]).join('·')}</span>` : '')
        + `</div><div>${escapeHtml(ev.detail)}</div>`
        + `<div class="box-hint" style="margin-top:3px;">据：${escapeHtml(ev.source)}</div></li>`;
    }).join('')
    + `</ul>`
    + appliedGuidelinesHtml;

  const yq = mh.yingqi;
  const paces = [yq.paceAdjustments.fast, yq.paceAdjustments.normal, yq.paceAdjustments.slow];
  document.getElementById('diagnostic-panel').innerHTML =
    `<div class="box-header compact-header"><h2 class="box-title">四季卦气与克应数理</h2><span class="box-hint">${escapeHtml(mh.seasonalQi.monthBranch)}月 · ${escapeHtml(mh.seasonalQi.season)}令</span></div>`
    + `<p style="margin:0 0 9px;font-size:0.84rem;">${escapeHtml(mh.seasonalQi.note)}</p>`
    + (mh.externalOmen ? `<div class="boundary-note" style="margin:0 0 10px;"><strong>外应录记：</strong>${escapeHtml(mh.externalOmen)}（${escapeHtml(mh.externalOmenNote)}）</div>` : '')
    + `<div class="timing-box"><h4>先天数应期参考（本卦数和 ${escapeHtml(yq.baseXiantianSum)} · 含动爻全和 ${escapeHtml(yq.fullXiantianSum)}）</h4>`
    + `<p style="margin:0 0 6px;">${escapeHtml(yq.elementTiming)}</p>`
    + `<ul class="timing-list">`
    + paces.map((p) => `<li><strong>${escapeHtml(p.label)} → ${escapeHtml(p.value)}</strong>：${escapeHtml(p.note)}</li>`).join('')
    + `<li>${escapeHtml(yq.unitNote)}</li>`
    + `</ul></div>`;
}

/**
 * 渲染周易古筮（朱熹《易学启蒙》变占七法）专属导航与解卦区。
 * @param {object} chart - 完整盘面对象。
 * @returns {void}
 */
function renderZhouyiSection(chart) {
  const zy = chart.zhouyi;
  const diag = zy.diagnosis;

  const renderTarget = (item, isPrimary) => {
    const posAttr = item.position ? ` data-lines="${escapeHtml(item.position)}"` : '';
    const xiangText = item.xiaoxiang || item.daxiang || '';
    return `<div class="zhuxi-target-item${isPrimary ? ' is-primary-target' : ''}"${posAttr}>`
      + `<div class="evidence-head"><strong>【${escapeHtml(item.role)}】${escapeHtml(item.label)}</strong>`
      + (item.position ? `<span class="line-link-pill">联动 ${LINE_NAMES_ZH[item.position - 1]}</span>` : '')
      + `</div>`
      + `<div style="font-family:var(--font-serif);margin-top:4px;">${escapeHtml(item.text)}</div>`
      + (xiangText ? `<div class="scripture-xiaoxiang">${escapeHtml(xiangText)}</div>` : '')
      + (item.plain ? `<div class="box-hint" style="margin-top:4px;">古注精解：${escapeHtml(item.plain)}</div>` : '')
      + `</div>`;
  };

  document.getElementById('school-chart-panel').innerHTML =
    `<div class="box-header compact-header"><h2 class="box-title">朱熹《易学启蒙》变占导航</h2><button type="button" class="rule-tag tone-info" data-rule="朱熹变占" data-classic-note="${escapeHtml(`《易学启蒙·考变占》：${zy.ruleQuote}`)}">变占七法原典</button></div>`
    + `<div class="zhuxi-card">`
    + `<h3 class="zhuxi-rule-title">动爻数：${escapeHtml(zy.movingCount)} 爻 · ${escapeHtml(zy.ruleName)}</h3>`
    + `<p style="margin:0 0 6px;font-size:0.84rem;color:var(--ink-secondary);">${escapeHtml(zy.ruleExplanation)}</p>`
    + `<blockquote class="maxim-quote" style="margin-top:5px;">${escapeHtml(zy.ruleQuote)}<span class="maxim-source">—— 朱熹《易学启蒙·考变占第四》</span></blockquote>`
    + `<div class="zhuxi-target-list">`
    + zy.primaryTexts.map((it) => renderTarget(it, true)).join('')
    + zy.secondaryTexts.map((it) => renderTarget(it, false)).join('')
    + `</div></div>`;

  const appliedGuidelinesHtml = Array.isArray(diag.appliedGuidelines) && diag.appliedGuidelines.length
    ? `<div class="boundary-note" style="margin-top:10px;"><strong>本次生效策略经验准则：</strong>${diag.appliedGuidelines.map((g) => escapeHtml(typeof g === 'string' ? g : g.rule)).join('；')}</div>`
    : '';

  document.getElementById('verdict-panel').innerHTML =
    `<div class="box-header compact-header"><h2 class="box-title">周易古筮经传研判</h2><span class="box-hint">观象玩辞 · 以经解经</span></div>`
    + `<div class="verdict-trend-row"><span class="trend-badge">${escapeHtml(diag.trend)}</span></div>`
    + `<div class="verdict-headline">${escapeHtml(diag.summary)}</div>`
    + `<ul class="evidence-list">`
    + diag.evidenceChain.map((ev) => {
      const posList = ev.highlightLines || [];
      return `<li class="evidence-item"${posList.length ? ` data-lines="${escapeHtml(posList.join(','))}"` : ''}>`
        + `<div class="evidence-head"><span class="evidence-label">${escapeHtml(ev.title)}</span>`
        + (posList.length ? `<span class="line-link-pill">联动 ${posList.map((p) => LINE_NAMES_ZH[p - 1]).join('·')}</span>` : '')
        + `</div><div>${escapeHtml(ev.detail)}</div>`
        + `<div class="box-hint" style="margin-top:3px;">据：${escapeHtml(ev.source)}</div></li>`;
    }).join('')
    + `</ul>`
    + appliedGuidelinesHtml;

  document.getElementById('diagnostic-panel').innerHTML =
    `<div class="box-header compact-header"><h2 class="box-title">大象君子处事法与古籍引文</h2></div>`
    + diag.classicalCitations.map((c) => `<blockquote class="maxim-quote">${escapeHtml(c.text)}<span class="maxim-source">—— ${escapeHtml(c.source)}</span></blockquote>`).join('');
}

/**
 * 渲染工作台右侧「周易原典」子页签内容（本卦/变卦/互卦切换与动爻高亮）。
 * @param {object} chart - 完整盘面对象。
 * @returns {void}
 */
export function renderScripturesPanel(chart) {
  const hex = chart.hexagrams;
  const movingSet = new Set(chart.casting.steps.filter((s) => s.isMoving).map((s) => s.position));
  const tabs = [{ id: 'ben', label: `本卦·${hex.ben.name}` }];
  if (hex.bian && hex.bian.number !== hex.ben.number) {
    tabs.push({ id: 'bian', label: `变卦·${hex.bian.name}` });
  }
  if (hex.hu) {
    tabs.push({ id: 'hu', label: `互卦·${hex.hu.name}` });
  }
  const activeId = tabs.some((t) => t.id === state.scriptureTab) ? state.scriptureTab : 'ben';
  state.scriptureTab = activeId;
  const targetHex = hex[activeId];

  const linesHtml = targetHex.lines.map((ln) => {
    const isMov = activeId === 'ben' && movingSet.has(ln.position);
    return `<div class="scripture-line-item${isMov ? ' is-moving-line' : ''}" data-lines="${escapeHtml(ln.position)}">`
      + `<strong>${escapeHtml(ln.label)}${isMov ? '（动）' : ''}：</strong>${escapeHtml(ln.yaoci)}`
      + `<span class="scripture-xiaoxiang">${escapeHtml(ln.xiaoxiang)}</span>`
      + `</div>`;
  }).join('');

  const yongHtml = targetHex.yongLine
    ? `<div class="scripture-line-item"><strong>${escapeHtml(targetHex.yongLine.label)}：</strong>${escapeHtml(targetHex.yongLine.yaoci)}<span class="scripture-xiaoxiang">${escapeHtml(targetHex.yongLine.xiaoxiang)}</span></div>`
    : '';

  document.getElementById('scriptures-panel').innerHTML =
    `<div class="box-header compact-header">`
    + `<h2 class="box-title">《周易》经传原文与古注精解</h2>`
    + `<div class="scripture-tabs">${tabs.map((t) => `<button type="button" class="scripture-tab${t.id === activeId ? ' is-active' : ''}" data-scripture-tab="${t.id}">${escapeHtml(t.label)}</button>`).join('')}</div>`
    + `</div>`
    + `<div class="scripture-body">`
    + `<div class="scripture-guaci">`
    + `<p><strong>${escapeHtml(targetHex.fullName)}卦辞：</strong>${escapeHtml(targetHex.guaci)}</p>`
    + `<p>${escapeHtml(targetHex.tuanzhuan)}</p>`
    + `<p>${escapeHtml(targetHex.daxiang)}</p>`
    + `<p class="scripture-plain"><strong>古注白话精解：</strong>${escapeHtml(targetHex.guaciPlain)}</p>`
    + `</div>`
    + `<div class="scripture-lines">${linesHtml}${yongHtml}</div>`
    + `</div>`;
}

/**
 * 统一激活或清除工作台「左盘右断」双向爻位高亮，按需平滑滚动左侧粘性排盘区至对应爻位。
 * @param {number[]} positions - 需高亮的爻位数组（1..6）；空数组则清空高亮。
 * @param {boolean} [scrollLeft=false] - 是否将左侧粘性卦盘平滑滚至对应爻位。
 * @returns {void}
 */
export function applyLineHighlights(positions, scrollLeft = false) {
  const posSet = new Set(positions);
  const root = document.getElementById('workbench-active');
  root.querySelectorAll('[data-line-pos]').forEach((el) => {
    el.classList.toggle('is-line-highlighted', posSet.has(Number(el.dataset.linePos)));
  });
  root.querySelectorAll('[data-lines]').forEach((el) => {
    const nums = el.dataset.lines.split(',').map(Number).filter(Boolean);
    el.classList.toggle('is-line-highlighted', nums.some((n) => posSet.has(n)));
  });

  if (scrollLeft && positions.length) {
    const leftPane = document.getElementById('workbench-left-sticky');
    const targetRow = leftPane.querySelector(`.najia-row[data-line-pos="${positions[0]}"]`)
      || leftPane.querySelector(`[data-line-pos="${positions[0]}"]`);
    if (targetRow) {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
}

/**
 * 为「左盘右断」工作台绑定双向悬停与点击锁定高亮事件（右侧点击同步平滑定位左侧对应爻位）。
 * @returns {void}
 */
export function bindBidirectionalHighlight() {
  const root = document.getElementById('workbench-active');
  const parsePositions = (el) => (
    el.dataset.linePos
      ? [Number(el.dataset.linePos)]
      : el.dataset.lines
        ? el.dataset.lines.split(',').map(Number).filter(Boolean)
        : []
  );

  root.querySelectorAll('[data-line-pos], [data-lines]').forEach((el) => {
    if (el.dataset.hlBound) return;
    el.dataset.hlBound = '1';
    el.addEventListener('mouseenter', () => applyLineHighlights(parsePositions(el), false));
    el.addEventListener('mouseleave', () => applyLineHighlights(state.lockedHighlightLines, false));
    el.addEventListener('click', (evt) => {
      if (evt.target.closest('[data-rule]')) return;
      const positions = parsePositions(el);
      const sameLock = positions.length === state.lockedHighlightLines.length
        && positions.every((p, i) => p === state.lockedHighlightLines[i]);
      state.lockedHighlightLines = sameLock ? [] : positions;
      applyLineHighlights(state.lockedHighlightLines, Boolean(!sameLock && el.closest('.workbench-right')));
    });
  });
}

/* ==========================================================================
   视图三：六十四卦典籍藏经阁
   ========================================================================== */

/**
 * 渲染六十四卦典籍藏经阁筛选网格。
 * @returns {void}
 */
export function renderLibraryGrid() {
  const { query, palace, special, selectedNumber } = state.libFilter;
  const q = query.trim().toLowerCase();
  const filtered = state.meta.hexagramsSummary.filter((h) => {
    if (palace !== '全部' && h.palace !== palace) return false;
    if (special === 'liuchong' && !h.isLiuchong) return false;
    if (special === 'liuhe' && !h.isLiuhe) return false;
    if (q) {
      const haystack = `${h.number} ${h.name} ${h.fullName} ${h.pinyin} ${h.palace}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  document.getElementById('lib-count').textContent = `共 ${filtered.length} / ${state.meta.hexagramsSummary.length} 卦`;
  document.getElementById('lib-grid').innerHTML = filtered
    .map((h) => (
      `<button type="button" class="lib-card${selectedNumber === h.number ? ' is-selected' : ''}" data-hex-num="${h.number}">`
      + `<span class="lib-card-num">第 ${String(h.number).padStart(2, '0')} 卦</span>`
      + `<span class="lib-card-sym">${escapeHtml(h.unicode)}</span>`
      + `<span class="lib-card-name">${escapeHtml(h.fullName)}</span>`
      + `<span class="lib-card-meta">${escapeHtml(h.palace)}宫 · ${escapeHtml(h.palaceRank)}${h.isLiuchong ? ' · 六冲' : h.isLiuhe ? ' · 六合' : ''}</span>`
      + `</button>`
    ))
    .join('');
}

/**
 * 查询并展示藏经阁中单卦的完整经传原文与静态纳甲六爻盘。
 * @param {number} num - 文王序卦号（1..64）。
 * @returns {Promise<void>}
 */
export async function openLibraryHexagram(num) {
  state.libFilter.selectedNumber = num;
  renderLibraryGrid();
  state.mobileLibDetailOpen = true;
  document.getElementById('library-layout').classList.add('is-mobile-detail-open');
  const detailEl = document.getElementById('lib-detail');
  detailEl.innerHTML = '<div class="lib-detail-placeholder"><p>正在查阅卷宗经传…</p></div>';

  try {
    const h = isBrowserStorageMode()
      ? await getOfflineHexagramDetail(num)
      : await apiJson(`/api/hexagram/${num}`);
    const najiaRows = [...h.staticNajia].reverse().map((ln) => (
      `<tr>`
      + `<td>${LINE_NAMES_ZH[ln.position - 1]}</td>`
      + `<td>${renderInlineYaoSvg(ln.bit === '1', null)}</td>`
      + `<td><strong>${escapeHtml(ln.liuqin)}</strong> ${escapeHtml(ln.ganzhi)}${escapeHtml(ln.element)}</td>`
      + `<td>${ln.isShi ? '<span class="shiying-badge is-shi">世</span>' : ln.isYing ? '<span class="shiying-badge">应</span>' : ''}</td>`
      + `</tr>`
    )).join('');

    const rel = h.relations;
    const relatedBtns = [
      `<button type="button" class="btn-outline btn-xs" data-jump-hex="${rel.hu.number}">互卦：${escapeHtml(rel.hu.fullName)}</button>`,
      `<button type="button" class="btn-outline btn-xs" data-jump-hex="${rel.cuo.number}">错卦：${escapeHtml(rel.cuo.fullName)}</button>`,
      `<button type="button" class="btn-outline btn-xs" data-jump-hex="${rel.zong.number}">综卦：${escapeHtml(rel.zong.fullName)}</button>`
    ].join('');

    detailEl.innerHTML =
      `<div class="mobile-back-bar">`
      + `<button type="button" class="btn-outline btn-xs btn-lib-mobile-back">← 返回 64 卦列表</button>`
      + `<span class="box-hint">第 ${h.number} 卦</span>`
      + `</div>`
      + `<div class="lib-detail-head">`
      + renderHexagramSvg({ binary: h.binary, size: 'md', showLabels: true, interactive: false })
      + `<div>`
      + `<div class="box-hint">第 ${h.number} 卦 · ${escapeHtml(h.pinyin)}</div>`
      + `<h2 class="box-title" style="font-size:1.25rem;margin:2px 0 4px;">${escapeHtml(h.unicode)} ${escapeHtml(h.fullName)}</h2>`
      + `<div class="box-hint">${escapeHtml(h.palace)}宫（${escapeHtml(h.palaceElement)}）· ${escapeHtml(h.palaceRank)} · 世${h.shiLine}应${h.yingLine}${h.isLiuchong ? ' · 六冲卦' : ''}${h.isLiuhe ? ' · 六合卦' : ''}</div>`
      + `</div></div>`
      + `<div class="lib-related-row">${relatedBtns}</div>`
      + `<div class="najia-table-wrap"><table class="najia-table" style="margin-bottom:12px;"><thead><tr><th>爻位</th><th>卦画</th><th>静态纳甲 · 六亲干支</th><th>世应</th></tr></thead><tbody>${najiaRows}</tbody></table></div>`
      + `<div class="scripture-body">`
      + `<div class="scripture-guaci">`
      + `<p><strong>卦辞：</strong>${escapeHtml(h.guaci)}</p>`
      + `<p>${escapeHtml(h.tuanzhuan)}</p>`
      + `<p>${escapeHtml(h.daxiang)}</p>`
      + `<p class="scripture-plain"><strong>古注白话精解：</strong>${escapeHtml(h.guaciPlain)}</p>`
      + `</div>`
      + `<div class="scripture-lines">`
      + h.lines.map((ln) => `<div class="scripture-line-item"><strong>${escapeHtml(ln.label)}：</strong>${escapeHtml(ln.yaoci)}<span class="scripture-xiaoxiang">${escapeHtml(ln.xiaoxiang)}</span></div>`).join('')
      + (h.yongLine ? `<div class="scripture-line-item"><strong>${escapeHtml(h.yongLine.label)}：</strong>${escapeHtml(h.yongLine.yaoci)}<span class="scripture-xiaoxiang">${escapeHtml(h.yongLine.xiaoxiang)}</span></div>` : '')
      + `</div></div>`;
  } catch (err) {
    detailEl.innerHTML = `<div class="lib-detail-placeholder"><p>读取卦象失败：${escapeHtml(err.message)}</p></div>`;
  }
}

/* ==========================================================================
   视图四：卦簿与验卦（主从双栏 Master-Detail）
   ========================================================================== */

/**
 * 检测旧版浏览器 localStorage 是否存有未迁移历史卦录，并控制迁移提示条显隐。
 * @returns {Array<object>} 检出的旧卦录数组。
 */
export function checkLegacyLocalLedger() {
  const banner = document.getElementById('ledger-migrate-banner');
  let legacyItems = [];
  try {
    const raw = localStorage.getItem(LEGACY_LEDGER_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) legacyItems = parsed.filter((x) => x && x.chartId && x.chart);
  } catch {
    legacyItems = [];
  }

  if (legacyItems.length && !state.legacyDismissed) {
    document.getElementById('ledger-migrate-text').textContent = `发现 ${legacyItems.length} 条旧版历史卦簿记录，可一键迁移至当前卦簿持久管理。`;
    banner.classList.remove('is-hidden');
  } else {
    banner.classList.add('is-hidden');
  }
  return legacyItems;
}

/**
 * 渲染卦簿左侧紧凑列表并同步高亮当前选中卦录。
 * @returns {void}
 */
export function renderLedgerMasterList() {
  const listEl = document.getElementById('ledger-list');
  if (!state.readings.length) {
    listEl.innerHTML = '<div class="folio-box empty-stage" style="margin:0;"><p class="empty-symbol" aria-hidden="true">䷿</p><h3 class="empty-title">暂无匹配的卦录</h3><p class="empty-desc">在「诚心起卦」排盘后自动保存，或调整上方筛选条件查看既有卷宗。</p></div>';
    return;
  }

  listEl.innerHTML = state.readings.map((item) => {
    const schoolName = SCHOOL_CONFIG[item.mode]?.shortName || item.mode;
    const hexDesc = item.bianName && item.bianName !== item.benName
      ? `${item.benName} 之 ${item.bianName}`
      : `${item.benName}（静卦）`;
    const outcome = item.verification?.outcome || 'pending';
    const aiCount = Number(item.aiCount || item.interpretationCount || 0);
    const stratVer = item.strategyVersion || item.strategyVersionId || 1;
    const createdText = item.createdAt ? String(item.createdAt).slice(0, 16).replace('T', ' ') : '';
    const isSelected = state.selectedLedgerId === item.chartId;

    return `<button type="button" class="ledger-row${isSelected ? ' is-selected' : ''}" role="option" aria-selected="${isSelected}" data-ledger-id="${escapeHtml(item.chartId)}">`
      + `<div class="ledger-row-top">`
      + `<span class="ledger-row-hex">${escapeHtml(hexDesc)}</span>`
      + `<span class="verify-status-pill is-${escapeHtml(outcome)}">${escapeHtml(OUTCOME_LABELS[outcome] || outcome)}</span>`
      + `</div>`
      + `<p class="ledger-row-q">${escapeHtml(item.question)}</p>`
      + `<div class="ledger-row-meta">`
      + `<span class="school-pill">${escapeHtml(schoolName)}</span>`
      + `<span class="cat-pill">${escapeHtml(item.categoryName || item.categoryId || '综合')}</span>`
      + `<span class="strategy-mini-badge">v${escapeHtml(stratVer)}</span>`
      + (aiCount > 0 ? `<span class="rule-tag tone-good">AI · ${aiCount}</span>` : '')
      + `<span>${escapeHtml(createdText)}</span>`
      + `</div>`
      + `</button>`;
  }).join('');
}

/**
 * 渲染卦簿右侧固定详情与结构化验卦复盘工作栏。
 * @param {string|null} chartId - 选中的卦盘唯一编号。
 * @returns {void}
 */
export function renderLedgerDetail(chartId) {
  const detailEl = document.getElementById('ledger-detail');
  const item = state.readings.find((r) => r.chartId === chartId);
  if (!item) {
    detailEl.innerHTML = '<div class="lib-detail-placeholder"><p class="empty-symbol" aria-hidden="true">䷿</p><p>选择左侧任一条卦录，在此查看摘要、重开原盘或快速录入验卦复盘。</p></div>';
    return;
  }

  const schoolName = SCHOOL_CONFIG[item.mode]?.name || item.mode;
  const hexDesc = item.bianName && item.bianName !== item.benName
    ? `${item.benName} 之 ${item.bianName}`
    : `${item.benName}（静卦）`;
  const aiCount = Number(item.aiCount || item.interpretationCount || 0);
  const stratVer = item.strategyVersion || item.strategyVersionId || 1;
  const createdText = item.createdAt ? String(item.createdAt).slice(0, 19).replace('T', ' ') : '';

  detailEl.innerHTML =
    `<div class="mobile-back-bar">`
    + `<button type="button" class="btn-outline btn-xs btn-ledger-mobile-back">← 返回卦录列表</button>`
    + `<span class="chart-id-code">#${escapeHtml(item.chartId)}</span>`
    + `</div>`
    + `<div class="ledger-detail-head" data-detail-chart="${escapeHtml(item.chartId)}">`
    + `<div style="min-width:0;">`
    + `<div class="banner-tags">`
    + `<span class="school-pill">${escapeHtml(schoolName)}</span>`
    + `<span class="cat-pill">${escapeHtml(item.categoryName || item.categoryId || '综合')}</span>`
    + `<span class="strategy-mini-badge">策略 v${escapeHtml(stratVer)}</span>`
    + (aiCount > 0 ? `<span class="rule-tag tone-good">已有 AI 解卦（${aiCount}）</span>` : '<span class="rule-tag">未 AI 解卦</span>')
    + `</div>`
    + `<h3 class="ledger-detail-title">${escapeHtml(hexDesc)} — ${escapeHtml(item.question)}</h3>`
    + `<div class="box-hint">${escapeHtml(createdText)} · <span class="chart-id-code">#${escapeHtml(item.chartId)}</span></div>`
    + `</div>`
    + `<div class="ledger-detail-actions">`
    + `<button type="button" class="btn-primary-sm btn-ledger-open" data-chart-id="${escapeHtml(item.chartId)}">重开此盘与 AI 对话</button>`
    + `<button type="button" class="btn-ghost btn-ledger-del" data-chart-id="${escapeHtml(item.chartId)}">删除</button>`
    + `</div>`
    + `</div>`
    + (item.ruleSummary ? `<div class="ledger-summary-excerpt">${escapeHtml(item.ruleSummary)}</div>` : '')
    + buildVerifyFormHtml(item.chartId, item.verification, '', item.mode || '');
}

/**
 * 按筛选条件拉取卦簿列表并刷新主从双栏视图（兼容后端 SQLite 与纯浏览器 IndexedDB）。
 * @returns {Promise<void>}
 */
export async function loadLedgerReadings() {
  try {
    let data;
    if (isBrowserStorageMode()) {
      data = await state.localClient.listReadings({
        mode: state.ledgerFilter.mode,
        outcome: state.ledgerFilter.outcome,
        search: state.ledgerFilter.search.trim(),
        limit: 100
      });
    } else {
      const params = new URLSearchParams();
      if (state.ledgerFilter.mode) params.set('mode', state.ledgerFilter.mode);
      if (state.ledgerFilter.outcome) params.set('outcome', state.ledgerFilter.outcome);
      if (state.ledgerFilter.search.trim()) params.set('search', state.ledgerFilter.search.trim());
      params.set('limit', '100');
      data = await apiJson(`/api/readings?${params.toString()}`);
    }
    state.readings = Array.isArray(data.items) ? data.items : [];
    state.readingsTotal = Number.isFinite(data.total) ? data.total : state.readings.length;
    document.getElementById('ledger-total-count').textContent = `共 ${state.readingsTotal} 条`;

    if (!state.readings.some((r) => r.chartId === state.selectedLedgerId)) {
      state.selectedLedgerId = state.readings.length ? state.readings[0].chartId : null;
    }
    renderLedgerMasterList();
    renderLedgerDetail(state.selectedLedgerId);
  } catch (err) {
    document.getElementById('ledger-list').innerHTML = `<div class="folio-box empty-stage"><p>加载卦簿失败：${escapeHtml(err.message)}</p></div>`;
    renderLedgerDetail(null);
  }
}

/**
 * 加载指定编号的完整卦盘、历史 AI 对话与验卦记录并切换至工作台（兼容 SQLite 与浏览器 IndexedDB）。
 * @param {string} chartId - 卦盘唯一编号。
 * @returns {Promise<void>}
 */
export async function openSavedReading(chartId) {
  try {
    const detail = isBrowserStorageMode()
      ? await state.localClient.getReading(chartId)
      : await apiJson(`/api/readings/${encodeURIComponent(chartId)}`);
    if (!detail) throw new Error('未找到对应卦盘记录');
    const chart = detail.chart;
    if (detail.strategy && !chart.strategy) chart.strategy = detail.strategy;
    state.currentChart = chart;
    state.currentInterpretations = Array.isArray(detail.interpretations) ? detail.interpretations : [];
    state.currentVerification = detail.verification || null;
    state.scriptureTab = 'ben';
    state.lockedHighlightLines = [];
    renderWorkbench(chart);
    switchView('workbench');
    showToast(`已从${getStorageLabel()}恢复原盘与 ${state.currentInterpretations.length} 条 AI 对话`);
  } catch (err) {
    showToast(`重开卦盘失败：${err.message}`);
  }
}

/* 视图五（策略演进中心）已模块化至 ./strategy-view.js 与 ./strategy-editor.js */

/**
 * 响应 AI 配置档案卡片的操作按钮（激活、编辑、连通测试、删除），统一复用于侧滑抽屉与策略页档案列表。
 * @param {Event} evt - 点击事件对象。
 * @returns {Promise<void>}
 */
export async function handleAiConfigCardAction(evt) {
  const card = evt.target.closest('[data-cfg-id]');
  if (!card) return;
  const cfgId = Number(card.dataset.cfgId);
  const isRemote = card.dataset.cfgRemote === '1';
  const cfg = state.aiConfigs.find((c) => Number(c.id) === cfgId && Boolean(c.remoteManaged) === isRemote);
  if (!cfg) return;

  const isManaged = Boolean(cfg.isManaged || cfg.isGlobal);

  if (evt.target.closest('.btn-cfg-edit')) {
    if (isManaged || !isUserCustomAiAllowed()) return;
    if (!state.aiDrawerOpen) {
      await openAiDrawer({ configId: cfgId });
    } else {
      populateAiFormFromConfig(cfg);
    }
  } else if (evt.target.closest('.btn-cfg-test-one')) {
    showToast(`正在探测「${cfg.name}」连通性…`);
    try {
      let res;
      if (isBrowserStorageMode()) {
        const fullCfg = await state.localClient.getAiConfigById(cfgId, { includeSecret: true });
        res = await probeBrowserDirectAi(fullCfg, 'test');
      } else {
        res = await apiJson('/api/ai/test', {
          configId: cfgId,
          id: cfgId,
          remoteManaged: Boolean(cfg.remoteManaged) || undefined
        });
      }
      showToast(res.ok
        ? `「${cfg.name}」连通成功（${res.latencyMs ?? 0} ms）`
        : `「${cfg.name}」连通失败：${res.error || '请检查地址与密钥'}`);
    } catch (err) {
      showToast(`测试失败：${err.message}`);
    }
  } else if (evt.target.closest('.btn-cfg-activate')) {
    if (!isManaged && !isUserCustomAiAllowed()) {
      showToast('管理员已开启强制统一托管，暂不可切换至个人配置');
      return;
    }
    try {
      if (isBrowserStorageMode()) await state.localClient.activateAiConfig(cfgId);
      else await apiJson(`/api/ai/configs/${cfgId}/activate`, { remoteManaged: Boolean(cfg.remoteManaged) || undefined });
      showToast(isManaged ? `已切换至统一托管通道「${cfg.name}」` : `已激活 AI 服务「${cfg.name}」`);
      await loadAiConfigs();
      if (!isManaged) scheduleAutoSync('ai-config-activate');
    } catch (err) {
      showToast(`切换失败：${err.message}`);
    }
  } else if (evt.target.closest('.btn-cfg-delete')) {
    if (isManaged) return;
    const confirmed = await openConfirmDialog({
      title: '删除 AI 模型档案',
      message: `确定要删除 AI 模型配置「${cfg.name}」吗？`,
      detail: `服务商：${cfg.provider} · 模型：${cfg.model || '未设置'}。删除后需重新录入配置与 API Key。`,
      confirmText: '确认删除',
      danger: true
    });
    if (!confirmed) return;
    try {
      if (isBrowserStorageMode()) await state.localClient.deleteAiConfig(cfgId);
      else await apiJson(`/api/ai/configs/${cfgId}`, undefined, 'DELETE');
      showToast(`已删除 AI 配置「${cfg.name}」`);
      if (Number(document.getElementById('ai-cfg-id').value) === cfgId) {
        resetAiConfigForm();
      }
      await loadAiConfigs();
      scheduleAutoSync('ai-config-delete');
    } catch (err) {
      showToast(`删除失败：${err.message}`);
    }
  }
}

/* 视图七（Web 管理后台）已模块化至 ./admin-view.js */

/**
 * 应用主题并同步顶部切换按钮、meta theme-color 与设置页按钮状态。
 * @param {'light'|'dark'} theme 目标主题
 * @param {boolean} [persist=true] 是否写入 localStorage
 * @returns {void}
 */
function applyThemePreference(theme, persist = true) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  const label = document.getElementById('theme-toggle-label');
  if (label) label.textContent = next === 'dark' ? '宣纸' : '曜墨';
  const metaThemeEl = document.getElementById('meta-theme-color');
  if (metaThemeEl) metaThemeEl.setAttribute('content', next === 'dark' ? '#141311' : '#F4EFE6');
  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    const active = btn.dataset.themeChoice === next;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // 隐私浏览模式下忽略持久化写入
    }
  }
}

/**
 * 渲染设置页的主题选中态、AI 摘要、运行模式与版本信息。
 * @returns {void}
 */
function renderSettingsView() {
  const theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    const active = btn.dataset.themeChoice === theme;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const ai = state.aiStatus || {};
  const isManaged = Boolean(ai.isManaged || ai.source === 'managed');
  const quota = ai.managedQuota || state.managedQuota || null;
  const sourceText = isManaged ? '管理员统一托管' : (ai.source === 'env' ? '服务端环境变量' : '个人模型配置');
  const aiSummary = document.getElementById('settings-ai-summary');
  if (aiSummary) {
    aiSummary.innerHTML = ai.configured
      ? `<div class="settings-kv"><span>当前模型</span><strong>${escapeHtml(ai.name || ai.model || '已配置')}</strong></div>`
        + `<div class="settings-kv"><span>服务来源</span><strong>${escapeHtml(sourceText)}</strong></div>`
        + `<div class="settings-kv"><span>服务商</span><strong>${escapeHtml(ai.provider || '—')}</strong></div>`
        + `<div class="settings-kv"><span>上下文</span><strong>${escapeHtml(formatTokenShort(ai.contextWindow || 1048576))}</strong></div>`
        + (isManaged && quota && Number(quota.dailyLimit) > 0
          ? `<div class="settings-kv"><span>今日托管配额</span><strong>剩余 ${escapeHtml(quota.remaining ?? 0)} / ${escapeHtml(quota.dailyLimit)} 次</strong></div>`
          : '')
      : '<span class="box-hint">还没有配置外部模型。未配置时使用本地规则推演，不会上传任何数据。</span>';
  }

  updateConnectionStatusUi();

  const dataSummary = document.getElementById('settings-data-summary');
  if (dataSummary) {
    dataSummary.innerHTML = `<div class="settings-kv"><span>数据存储</span><strong>${escapeHtml(getStorageLabel())}</strong></div>`;
  }
}

/**
 * 打开设置页开源声明里的项目链接：桌面端交给受限原生命令用系统浏览器打开，普通浏览器保留 target="_blank"。
 * @param {MouseEvent} event 链接点击事件。
 * @returns {Promise<void>}
 */
async function handleOpenSourceLink(event) {
  const link = event.target.closest('[data-open-source-link]');
  if (!link) return;
  const isDesktop = Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__?.core?.invoke);
  if (!isDesktop) return;
  event.preventDefault();
  try {
    await invokeTauriCommand('desktop_open_url', { url: link.href });
  } catch (err) {
    showToast(`打开链接失败：${err.message}`);
  }
}

/**
 * 启动前端应用：恢复主题与侧栏折叠态、初始化 Tauri 无边框窗口控制、绑定全部视图与抽屉交互并拉取 /api/meta。
 * @returns {Promise<void>}
 */
export async function initApp() {
  if (window.location.hostname === 'appassets.androidplatform.net' && window.YijingAndroid) {
    window.__YIJING_PLATFORM__ = 'android-apk';
  }
  let savedTheme = 'light';
  let savedSidebarCollapsed = false;
  try {
    savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'light';
    savedSidebarCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    savedTheme = 'light';
    savedSidebarCollapsed = false;
  }
  applyThemePreference(savedTheme, false);
  applySidebarCollapsed(savedSidebarCollapsed, false);

  // 1. 左侧可折叠导航栏、手机底栏、Tauri 窗口控制、用户中心抽屉、AI 抽屉与主题切换
  document.getElementById('btn-sidebar-toggle').addEventListener('click', () => {
    applySidebarCollapsed(!state.sidebarCollapsed, true);
  });
  document.querySelectorAll('.nav-tab, .mobile-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('btn-account-goto-admin').addEventListener('click', () => {
    closeAccountDrawer();
    switchView('admin', 'users');
  });
  initDesktopWindowControls();
  adminCtrl.bindAdminEvents();
  document.getElementById('btn-account-status').addEventListener('click', () => openAccountDrawer());
  document.getElementById('client-server-form').addEventListener('submit', (event) => handleClientServerSettings(event, 'save'));
  document.getElementById('btn-client-server-test').addEventListener('click', (event) => handleClientServerSettings(event, 'test'));
  document.getElementById('btn-client-server-reset').addEventListener('click', (event) => handleClientServerSettings(event, 'reset'));
  document.getElementById('btn-account-drawer-close').addEventListener('click', closeAccountDrawer);
  document.getElementById('account-drawer-backdrop').addEventListener('click', closeAccountDrawer);
  const accountDrawerEl = document.getElementById('account-drawer');
  accountDrawerEl.addEventListener('transitionend', (evt) => {
    if (evt.target === accountDrawerEl && evt.propertyName === 'transform' && state.accountDrawerOpen) {
      window.clearTimeout(state.accountDrawerSettleTimer);
      state.accountDrawerSettleTimer = null;
      accountDrawerEl.classList.add('is-settled');
    }
  });
  document.getElementById('btn-auth-mode-login').addEventListener('click', () => setAuthFormMode('login'));
  document.getElementById('btn-auth-mode-register').addEventListener('click', () => {
    setAuthFormMode('register');
    fetchAuthPolicy(document.getElementById('auth-invite-code').value.trim());
  });
  document.getElementById('btn-auth-back-login').addEventListener('click', () => setAuthFormMode('login'));
  document.getElementById('btn-access-pass-logout')?.addEventListener('click', handleAccessPassLogout);

  // 全站访问门禁页事件绑定
  document.getElementById('btn-gate-theme-toggle')?.addEventListener('click', () => {
    applyThemePreference(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });
  document.getElementById('site-access-gate')?.addEventListener('click', (evt) => {
    const toggleBtn = evt.target.closest('[data-toggle-pwd]');
    if (toggleBtn) {
      const input = document.getElementById(toggleBtn.dataset.togglePwd);
      if (!input) return;
      const isPwd = input.type === 'password';
      input.type = isPwd ? 'text' : 'password';
      toggleBtn.textContent = isPwd ? '隐藏' : '显示';
      return;
    }
    const tabBtn = evt.target.closest('[data-gate-tab]');
    if (tabBtn) {
      setSiteGateTab(tabBtn.dataset.gateTab);
      if (tabBtn.dataset.gateTab === 'register') {
        fetchAuthPolicy(document.getElementById('gate-reg-invite-code')?.value.trim() || '');
      }
    }
  });
  document.getElementById('gate-reg-password')?.addEventListener('input', (evt) => {
    evaluatePasswordStrength(evt.target.value, {
      boxId: 'gate-reg-pwd-strength',
      labelId: 'gate-reg-pwd-strength-label',
      alwaysShowWhenNonEmpty: true
    });
  });
  document.getElementById('gate-reg-invite-code')?.addEventListener('blur', (evt) => {
    if (state.gateTab === 'register') fetchAuthPolicy(evt.target.value.trim());
  });
  document.getElementById('btn-gate-check-invite')?.addEventListener('click', () => {
    fetchAuthPolicy(document.getElementById('gate-reg-invite-code')?.value.trim() || '');
  });
  document.getElementById('btn-gate-back-login')?.addEventListener('click', () => setSiteGateTab('login'));
  document.getElementById('gate-login-form')?.addEventListener('submit', handleGateLoginSubmit);
  document.getElementById('gate-register-form')?.addEventListener('submit', handleGateRegisterSubmit);
  document.getElementById('gate-access-form')?.addEventListener('submit', handleGateAccessCodeSubmit);
  document.getElementById('auth-password').addEventListener('input', (evt) => evaluatePasswordStrength(evt.target.value));
  document.getElementById('profile-new-password')?.addEventListener('input', (evt) => {
    evaluatePasswordStrength(evt.target.value, {
      boxId: 'profile-pwd-strength',
      labelId: 'profile-pwd-strength-label',
      alwaysShowWhenNonEmpty: true
    });
  });
  document.getElementById('account-drawer')?.addEventListener('click', (evt) => {
    const toggleBtn = evt.target.closest('[data-toggle-pwd]');
    if (!toggleBtn) return;
    const input = document.getElementById(toggleBtn.dataset.togglePwd);
    if (!input) return;
    const isPwd = input.type === 'password';
    input.type = isPwd ? 'text' : 'password';
    toggleBtn.textContent = isPwd ? '隐藏' : '显示';
  });
  document.getElementById('auth-invite-code').addEventListener('blur', (evt) => {
    const code = evt.target.value.trim();
    if (state.authMode === 'register') fetchAuthPolicy(code);
  });
  document.getElementById('btn-auth-check-invite').addEventListener('click', () => {
    fetchAuthPolicy(document.getElementById('auth-invite-code').value.trim());
  });
  document.getElementById('auth-form').addEventListener('submit', handleAuthSubmit);

  document.querySelectorAll('[data-account-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchAccountTab(btn.dataset.accountTab));
  });
  document.getElementById('btn-account-export-data').addEventListener('click', () => handleExportAccountData());
  document.getElementById('btn-guest-export-data').addEventListener('click', () => handleExportAccountData());
  const accImportInput = document.getElementById('account-import-file');
  document.getElementById('btn-account-import-data').addEventListener('click', () => accImportInput.click());
  accImportInput.addEventListener('change', async () => {
    const file = accImportInput.files[0];
    if (file) await handleImportAccountData(file);
    accImportInput.value = '';
  });
  document.getElementById('btn-account-clear-data').addEventListener('click', handleClearAccountData);
  document.getElementById('btn-account-self-delete').addEventListener('click', handleSelfDeleteAccount);

  document.getElementById('btn-my-invite-create').addEventListener('click', handleCreatePersonalInvite);
  document.getElementById('btn-my-invites-refresh').addEventListener('click', () => loadAccountInvites());
  document.getElementById('my-invites-list').addEventListener('click', async (evt) => {
    const row = evt.target.closest('[data-my-invite-id]');
    if (!row) return;
    const invId = row.dataset.myInviteId;
    const code = row.dataset.myInviteCode;
    if (evt.target.closest('.btn-my-invite-copy-code')) {
      copyTextToClipboard(code, `已复制邀请码：${code}`);
    } else if (evt.target.closest('.btn-my-invite-copy-link')) {
      copyTextToClipboard(buildInviteShareUrl(code), `已复制完整邀请链接（${code}）`);
    } else if (evt.target.closest('.btn-my-invite-revoke')) {
      const ok = await openConfirmDialog({
        title: '吊销专属邀请码',
        message: `确定要吊销邀请码「${code}」吗？`,
        detail: '吊销后新用户无法再使用该邀请码注册。',
        confirmText: '确认吊销',
        danger: true
      });
      if (!ok) return;
      try {
        const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
        await apiJson(`${base}/api/account/invites/${encodeURIComponent(invId)}`, undefined, 'DELETE', { token: state.storagePrefs.token });
        showToast(`已吊销邀请码 ${code}`);
        await loadAccountInvites();
      } catch (err) {
        showToast(`吊销邀请码失败：${err.message}`);
      }
    }
  });

  document.getElementById('btn-refresh-sessions').addEventListener('click', () => {
    loadAccountSessions();
    loadAccountSecurityLogs();
  });
  document.getElementById('btn-refresh-security-logs')?.addEventListener('click', () => loadAccountSecurityLogs());
  document.getElementById('btn-revoke-other-sessions').addEventListener('click', handleRevokeOtherSessions);
  document.getElementById('account-sessions-list').addEventListener('click', async (evt) => {
    const revokeBtn = evt.target.closest('.btn-session-revoke');
    if (!revokeBtn) return;
    const card = revokeBtn.closest('[data-session-id]');
    if (!card) return;
    const sessionId = card.dataset.sessionId;
    const targetSession = state.accountSessions.find((s) => String(s.id) === String(sessionId));
    const confirmed = await openConfirmDialog({
      title: '强制下线该设备',
      message: `确定要吊销「${targetSession?.deviceLabel || '该登录设备'}」的会话凭证吗？`,
      detail: `来源 IP：${targetSession?.ip || '未知'}。下线后该设备需重新输入密码登录。`,
      confirmText: '确认下线',
      danger: true
    });
    if (!confirmed) return;
    revokeBtn.disabled = true;
    revokeBtn.textContent = '下线中…';
    try {
      const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
      await apiJson(`${base}/api/auth/sessions/${encodeURIComponent(sessionId)}`, undefined, 'DELETE', { token: state.storagePrefs.token });
      showToast('已远程下线该设备');
      await loadAccountSessions();
    } catch (err) {
      showToast(`下线设备失败：${err.message}`);
      revokeBtn.disabled = false;
      revokeBtn.textContent = '下线该设备';
    }
  });
  document.getElementById('account-avatar')?.addEventListener('click', () => {
    if (!getActiveUser()) return;
    switchAccountTab('profile', false);
    document.getElementById('btn-profile-avatar-upload')?.focus();
  });
  const avatarFileInput = document.getElementById('profile-avatar-file');
  document.getElementById('btn-profile-avatar-upload')?.addEventListener('click', () => avatarFileInput?.click());
  avatarFileInput?.addEventListener('change', async () => {
    const file = avatarFileInput.files?.[0];
    avatarFileInput.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressAvatarImageFile(file);
      state.profileAvatarDraft = dataUrl;
      state.profileAvatarDirty = true;
      renderProfileAvatarEditor();
      showToast('头像图片已裁剪就绪，点击「保存资料与安全设置」生效');
    } catch (err) {
      showToast(err.message || '头像图片处理失败');
    }
  });
  document.getElementById('btn-profile-avatar-reset')?.addEventListener('click', () => {
    state.profileAvatarDraft = null;
    state.profileAvatarDirty = true;
    renderProfileAvatarEditor();
    showToast('已恢复默认印章头像，保存后生效');
  });
  document.getElementById('profile-avatar-presets')?.addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-avatar-preset]');
    if (!btn) return;
    state.profileAvatarDraft = btn.dataset.avatarPreset || null;
    state.profileAvatarDirty = true;
    renderProfileAvatarEditor();
  });
  document.getElementById('profile-update-form').addEventListener('submit', handleProfileUpdate);
  document.getElementById('btn-auth-logout').addEventListener('click', handleAuthLogout);

  // 内置企业级确认/输入对话框与全自动连接探针监听
  document.getElementById('btn-confirm-ok').addEventListener('click', () => closeConfirmDialog(true));
  document.getElementById('btn-confirm-cancel').addEventListener('click', () => closeConfirmDialog(false));
  document.getElementById('btn-confirm-close').addEventListener('click', () => closeConfirmDialog(false));
  document.getElementById('app-confirm-backdrop').addEventListener('click', () => closeConfirmDialog(false));
  document.getElementById('confirm-modal-input').addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter') {
      evt.preventDefault();
      closeConfirmDialog(true);
    }
  });
  document.getElementById('sidebar-status-card').addEventListener('click', () => {
    runHealthProbe({ silent: false, autoSyncOnRecover: true });
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_PREFS_KEY && event.key !== null) return;
    const prefs = loadStoragePrefs();
    if (prefs.token !== state.storagePrefs.token || prefs.user?.id !== state.storagePrefs.user?.id) window.location.reload();
  });
  window.addEventListener('online', () => {
    state.connection.online = true;
    updateConnectionStatusUi();
    runHealthProbe({ silent: true, autoSyncOnRecover: true });
  });
  window.addEventListener('offline', () => {
    runHealthProbe({ silent: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const now = Date.now();
      if (now - state.connection.lastFocusSyncAt >= 15000) {
        state.connection.lastFocusSyncAt = now;
        runHealthProbe({ silent: true, autoSyncOnRecover: true });
      }
    }
  });
  window.addEventListener('focus', () => {
    const now = Date.now();
    if (now - state.connection.lastFocusSyncAt >= 15000) {
      state.connection.lastFocusSyncAt = now;
      runHealthProbe({ silent: true, autoSyncOnRecover: true });
    }
  });

  document.getElementById('btn-ai-status').addEventListener('click', () => openAiDrawer());
  document.getElementById('btn-ai-drawer-close').addEventListener('click', closeAiDrawer);
  document.getElementById('ai-drawer-backdrop').addEventListener('click', closeAiDrawer);
  const aiDrawerEl = document.getElementById('ai-drawer');
  aiDrawerEl.addEventListener('transitionend', (evt) => {
    if (evt.target === aiDrawerEl && evt.propertyName === 'transform' && state.aiDrawerOpen) {
      window.clearTimeout(state.drawerSettleTimer);
      state.drawerSettleTimer = null;
      aiDrawerEl.classList.add('is-settled');
    }
  });
  document.getElementById('btn-ai-new-profile').addEventListener('click', resetAiConfigForm);
  document.getElementById('btn-strategy-open-drawer').addEventListener('click', () => openAiDrawer());
  document.getElementById('btn-strategy-add-ai').addEventListener('click', () => openAiDrawer({ fresh: true }));
  document.getElementById('btn-ai-open-drawer').addEventListener('click', () => openAiDrawer());

  document.getElementById('theme-toggle').addEventListener('click', () => {
    applyThemePreference(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });
  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.addEventListener('click', () => applyThemePreference(btn.dataset.themeChoice));
  });
  document.querySelectorAll('[data-sidebar-choice]').forEach((btn) => {
    btn.addEventListener('click', () => applySidebarCollapsed(btn.dataset.sidebarChoice === 'collapsed', true));
  });
  document.getElementById('settings-ai-open').addEventListener('click', () => openAiDrawer());
  document.getElementById('btn-settings-export-data').addEventListener('click', () => {
    const scopes = [...document.querySelectorAll('[data-backup-scope]')]
      .filter((input) => input.checked)
      .map((input) => input.dataset.backupScope);
    handleExportAccountData({
      scopes,
      includeKeys: document.getElementById('settings-backup-include-keys').checked,
      format: document.getElementById('settings-backup-format').value
    });
  });
  const settingsImportFile = document.getElementById('settings-import-file');
  document.getElementById('btn-settings-import-data').addEventListener('click', () => settingsImportFile.click());
  settingsImportFile.addEventListener('change', async () => {
    const file = settingsImportFile.files[0];
    settingsImportFile.value = '';
    if (file) await handleImportAccountData(file);
  });
  // API Key 只随 AI 配置走：未勾选 AI 配置时禁用 Key 开关，避免静默忽略
  const aiScopeInput = document.querySelector('[data-backup-scope="aiConfigs"]');
  const backupKeyToggle = document.getElementById('settings-backup-include-keys');
  const syncBackupKeyToggle = () => {
    backupKeyToggle.disabled = !aiScopeInput.checked;
    if (!aiScopeInput.checked) backupKeyToggle.checked = false;
  };
  aiScopeInput.addEventListener('change', syncBackupKeyToggle);
  syncBackupKeyToggle();
  document.getElementById('settings-open-source').addEventListener('click', handleOpenSourceLink);
  document.getElementById('active-chart-pill').addEventListener('click', () => switchView('workbench'));
  document.getElementById('btn-go-cast').addEventListener('click', () => switchView('cast'));
  document.getElementById('btn-recast').addEventListener('click', () => switchView('cast'));

  // 2. 起卦页：流派、场景示例芯片、占类、策略建议与起卦方式
  document.querySelectorAll('.school-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.userTouchedSchool = true;
      selectSchool(btn.dataset.mode);
    });
  });
  const applyCastCategory = (catId) => {
    state.category = catId;
    renderCategoryGrid();
    updateCastInquiryHelpers();
    updateCastStrategyHint();
  };
  document.getElementById('question-input').addEventListener('input', () => {
    updateCastInquiryHelpers();
    updateCastStrategyHint();
  });
  document.getElementById('cast-classify-bar')?.addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-apply-cat]');
    if (!btn) return;
    applyCastCategory(btn.dataset.applyCat);
  });
  document.getElementById('custom-category-name')?.addEventListener('input', (evt) => {
    state.customCategoryName = evt.target.value.trim();
  });
  document.getElementById('custom-primary-yongshen')?.addEventListener('change', (evt) => {
    state.customPrimaryYongshen = evt.target.value;
  });
  document.getElementById('cast-subject-role')?.addEventListener('change', (evt) => {
    state.subjectRole = evt.target.value;
    updateCastInquiryHelpers();
  });
  document.getElementById('cast-illness-duration')?.addEventListener('change', (evt) => {
    state.illnessDuration = evt.target.value;
  });
  document.getElementById('example-scenarios').addEventListener('click', (evt) => {
    const chip = evt.target.closest('[data-scenario-q]');
    if (!chip) return;
    document.getElementById('question-input').value = chip.dataset.scenarioQ;
    const catId = chip.dataset.scenarioCat;
    if (catId && (catId === 'auto' || catId === 'general' || catId === 'custom' || state.meta.categories.some((c) => c.id === catId))) {
      applyCastCategory(catId);
    } else {
      updateCastInquiryHelpers();
      updateCastStrategyHint();
    }
    showToast(`已载入示例场景：${chip.textContent}`);
  });
  document.getElementById('category-grid').addEventListener('click', (evt) => {
    const moreBtn = evt.target.closest('#btn-category-more');
    if (moreBtn) {
      state.categoryMoreOpen = !state.categoryMoreOpen;
      const panel = document.getElementById('category-more-panel');
      if (panel) panel.classList.toggle('is-hidden', !state.categoryMoreOpen);
      moreBtn.setAttribute('aria-expanded', state.categoryMoreOpen ? 'true' : 'false');
      moreBtn.textContent = state.categoryMoreOpen ? '收起 ▴' : '更多占类 ▾';
      return;
    }
    const chip = evt.target.closest('[data-cat]');
    if (!chip) return;
    if (chip.closest('#category-more-panel')) {
      state.categoryMoreOpen = false;
    }
    applyCastCategory(chip.dataset.cat);
  });
  document.getElementById('cast-strategy-hint').addEventListener('click', (evt) => {
    const recBtn = evt.target.closest('[data-apply-rec-mode]');
    if (!recBtn) return;
    const mode = recBtn.dataset.applyRecMode;
    selectSchool(mode);
    showToast(`已按策略建议切换至「${SCHOOL_CONFIG[mode].name}」`);
  });
  document.getElementById('method-tabs').addEventListener('click', (evt) => {
    const tab = evt.target.closest('[data-method]');
    if (tab) selectMethod(tab.dataset.method);
  });

  // 三钱摇卦、大衍筮法、梅花起卦与手动录爻
  document.getElementById('btn-coin-step').addEventListener('click', () => handleStepCast('coins'));
  document.getElementById('btn-coin-all').addEventListener('click', () => submitDivine({ method: 'coins' }));
  document.getElementById('btn-coin-reset').addEventListener('click', () => {
    state.stepLines = [];
    renderCoinTray(['待', '待', '待'], false);
    document.getElementById('coin-last-result').textContent = '';
    renderStepStageState();
    renderLivePreview();
  });

  document.getElementById('btn-dayan-step').addEventListener('click', () => handleStepCast('dayan'));
  document.getElementById('btn-dayan-all').addEventListener('click', () => submitDivine({ method: 'dayan' }));
  document.getElementById('btn-dayan-reset').addEventListener('click', () => {
    state.stepLines = [];
    document.getElementById('dayan-changes-view').innerHTML = '';
    document.getElementById('dayan-last-result').textContent = '';
    renderStepStageState();
    renderLivePreview();
  });

  document.getElementById('btn-finalize-cast').addEventListener('click', () => {
    submitDivine({ method: 'manual', lines: state.stepLines.map((s) => s.value) });
  });
  document.querySelectorAll('.btn-meihua-submit').forEach((btn) => {
    btn.addEventListener('click', () => submitDivine({ method: btn.dataset.method }));
  });
  renderManualRows();
  document.getElementById('manual-rows').addEventListener('click', (evt) => {
    const btn = evt.target.closest('.manual-choice');
    if (!btn) return;
    state.manualLines[Number(btn.dataset.idx)] = Number(btn.dataset.val);
    renderManualRows();
    renderLivePreview();
  });
  document.getElementById('btn-manual-cast').addEventListener('click', () => {
    submitDivine({ method: 'manual', lines: [...state.manualLines] });
  });

  // 历法口径面板事件
  ['cal-datetime', 'cal-use-tst', 'cal-longitude'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      state.userTouchedCalendar = true;
      updateCalendarSummary();
    });
  });
  document.querySelectorAll('input[name="dayBoundary"]').forEach((r) => {
    r.addEventListener('change', () => {
      state.userTouchedCalendar = true;
      updateCalendarSummary();
    });
  });
  document.getElementById('btn-cal-now').addEventListener('click', () => {
    document.getElementById('cal-datetime').value = '';
    updateCalendarSummary();
  });
  document.querySelectorAll('.city-presets [data-lon]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.userTouchedCalendar = true;
      document.getElementById('cal-longitude').value = btn.dataset.lon;
      document.getElementById('cal-use-tst').checked = true;
      updateCalendarSummary();
    });
  });

  // 3. 工作台：四子页签切换、复制导出、AI 流式解卦、停止生成与快捷追问
  document.querySelectorAll('[data-wb-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchWorkbenchTab(btn.dataset.wbTab));
  });
  document.querySelectorAll('[data-strategy-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchStrategyTab(btn.dataset.strategyTab));
  });

  document.getElementById('btn-copy-text').addEventListener('click', () => {
    if (state.currentChart) copyTextToClipboard(state.currentChart.textChart, '已复制纯文本卦盘');
  });
  document.getElementById('btn-copy-prompt').addEventListener('click', () => {
    if (state.currentChart) copyTextToClipboard(state.currentChart.aiPrompt, '已复制零幻觉 AI Prompt');
  });
  document.getElementById('btn-export-html').addEventListener('click', async () => {
    if (!state.currentChart) return;
    try {
      let htmlText;
      if (isBrowserStorageMode()) {
        htmlText = exportOfflineChartHtml(state.currentChart, {
          interpretations: state.currentInterpretations,
          verification: state.currentVerification
        });
      } else {
        const exportHeaders = { 'Content-Type': 'application/json' };
        if (state.storagePrefs.token && !state.serverSyncState?.connected && (!state.storagePrefs.accountServer || state.storagePrefs.accountServer === window.location.origin)) {
          exportHeaders.Authorization = `Bearer ${state.storagePrefs.token}`;
        }
        const res = await fetch('/api/export-html', {
          method: 'POST',
          headers: exportHeaders,
          credentials: 'same-origin',
          body: JSON.stringify(state.currentChart)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        htmlText = await res.text();
      }
      saveTextFile(`易道卷宗-${state.currentChart.hexagrams.ben.fullName}-${state.currentChart.chartId}.html`, 'text/html;charset=utf-8', htmlText);
      const stratVer = state.currentChart.strategy?.version || state.activeStrategy?.version || 1;
      const aiCount = state.currentInterpretations.filter((m) => m.role === 'assistant').length;
      showToast(`已导出古典卷宗 HTML（策略 v${stratVer} · ${aiCount ? `含 ${aiCount} 段 AI 解卦` : '完整盘面与古籍证据链'}）`);
    } catch (err) {
      showToast(`导出 HTML 失败：${err.message}`);
    }
  });

  document.getElementById('ai-chat-thread').addEventListener('click', async (evt) => {
    const copyBtn = evt.target.closest('.btn-copy-ai-msg');
    if (!copyBtn) return;
    const idx = Number(copyBtn.dataset.copyAiIdx);
    const msg = state.currentInterpretations[idx];
    if (!msg?.content) return;
    await copyTextToClipboard(msg.content, '已复制此段 AI 解卦内容');
    copyBtn.classList.add('is-copied');
    copyBtn.textContent = '已复制';
    window.setTimeout(() => {
      if (copyBtn.isConnected) {
        copyBtn.classList.remove('is-copied');
        copyBtn.textContent = '复制此段';
      }
    }, 1600);
  });

  document.getElementById('btn-ai-interpret').addEventListener('click', () => {
    runAiInterpretation({ allowLocalFallback: false });
  });
  document.getElementById('btn-ai-stop').addEventListener('click', () => {
    if (state.aiAbortController) {
      state.aiUserAborted = true;
      state.aiAbortController.abort();
    }
  });
  document.getElementById('btn-ai-local-fallback').addEventListener('click', () => {
    runAiInterpretation({ allowLocalFallback: true });
  });
  document.getElementById('ai-quick-prompts').addEventListener('click', (evt) => {
    const chip = evt.target.closest('[data-quick-prompt]');
    if (!chip || state.aiStreaming) return;
    runAiInterpretation({
      followUpQuestion: chip.dataset.quickPrompt,
      allowLocalFallback: !state.aiStatus.configured
    });
  });
  document.getElementById('ai-followup-form').addEventListener('submit', (evt) => {
    evt.preventDefault();
    const q = document.getElementById('ai-followup-input').value.trim();
    if (!q) {
      showToast('请输入同盘追问的问题细节');
      return;
    }
    runAiInterpretation({ followUpQuestion: q, allowLocalFallback: !state.aiStatus.configured });
  });

  document.getElementById('scriptures-panel').addEventListener('click', (evt) => {
    const tab = evt.target.closest('[data-scripture-tab]');
    if (!tab || !state.currentChart) return;
    state.scriptureTab = tab.dataset.scriptureTab;
    renderScripturesPanel(state.currentChart);
    bindBidirectionalHighlight();
  });

  // 4. 全局快捷键（Ctrl/Cmd+Enter 快捷起卦或发追问，Esc 关闭确认框/抽屉/浮窗，模态/抽屉 Tab 焦点循环）与验卦表单委托
  window.__yijingCloseTopOverlay = () => {
    if (state.confirmModalOpen) { closeConfirmDialog(false); return true; }
    if (state.accountDrawerOpen) { closeAccountDrawer(); return true; }
    if (state.aiDrawerOpen) { closeAiDrawer(); return true; }
    const pop = document.getElementById('rule-popover');
    if (pop && !pop.classList.contains('is-hidden')) { closeRulePopover(); return true; }
    return false;
  };

  document.addEventListener('keydown', (evt) => {
    if (evt.key === 'Tab') {
      const containerId = state.confirmModalOpen
        ? 'app-confirm-modal'
        : (state.accountDrawerOpen ? 'account-drawer' : (state.aiDrawerOpen ? 'ai-drawer' : ''));
      const container = containerId ? document.getElementById(containerId) : null;
      if (container) {
        const focusables = [...container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
          .filter((el) => el.offsetParent !== null && !el.closest('.is-hidden'));
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (evt.shiftKey && (!container.contains(document.activeElement) || document.activeElement === first)) {
            evt.preventDefault();
            last.focus();
          } else if (!evt.shiftKey && (!container.contains(document.activeElement) || document.activeElement === last)) {
            evt.preventDefault();
            first.focus();
          }
        }
      }
      return;
    }

    if (evt.key === 'Escape') {
      window.__yijingCloseTopOverlay();
      return;
    }

    if ((evt.ctrlKey || evt.metaKey) && evt.key === 'Enter') {
      if (state.confirmModalOpen || state.aiDrawerOpen || state.accountDrawerOpen || state.activeView === 'settings') return;
      if (state.activeView === 'cast') {
        evt.preventDefault();
        if (state.method === 'manual') {
          submitDivine({ method: 'manual', lines: [...state.manualLines] });
        } else {
          submitDivine({ method: state.method });
        }
      } else if (state.activeView === 'workbench' && document.activeElement?.id === 'ai-followup-input') {
        evt.preventDefault();
        document.getElementById('ai-followup-form').requestSubmit();
      }
    }
  });

  document.addEventListener('click', (evt) => {
    const tagChip = evt.target.closest('.tag-toggle-chip');
    if (tagChip) {
      const selected = tagChip.classList.toggle('is-selected');
      tagChip.setAttribute('aria-pressed', selected ? 'true' : 'false');
      const formBox = tagChip.closest('.verify-form-box');
      if (formBox) {
        const tag = tagChip.dataset.feedbackTag || '';
        const liveHint = formBox.querySelector('.verify-tag-live-hint');
        if (liveHint) {
          const guideMap = state.meta.feedbackTagGuide || FEEDBACK_TAG_GUIDE;
          const desc = guideMap[tag] || FEEDBACK_TAG_GUIDE[tag] || '';
          liveHint.textContent = desc
            ? `${tag}：${desc}`
            : `已${selected ? '选中' : '取消'}「${tag}」`;
        }
        const advDetails = formBox.querySelector('.feedback-advanced-details');
        const advCountEl = advDetails?.querySelector('.feedback-adv-count');
        if (advDetails && advCountEl) {
          const advSelected = advDetails.querySelectorAll('.tag-toggle-chip.is-selected').length;
          advCountEl.textContent = advSelected > 0 ? `已选 ${advSelected} 项` : '';
          advCountEl.classList.toggle('is-hidden', advSelected === 0);
        }
      }
      return;
    }

    const saveVerifyBtn = evt.target.closest('.btn-save-verify');
    if (saveVerifyBtn) {
      const formBox = saveVerifyBtn.closest('.verify-form-box');
      submitVerificationForm(formBox, formBox.dataset.verifyChart);
      return;
    }

    if (evt.target.closest('.btn-jump-optimize')) {
      switchView('strategy', 'optimize');
      return;
    }

    const evBtn = evt.target.closest('.btn-open-evidence');
    if (evBtn) {
      openSavedReading(evBtn.dataset.evidenceId);
    }
  });

  // 5. 古籍规则浮窗交互
  document.addEventListener('mouseover', (evt) => {
    if (state.aiDrawerOpen || state.accountDrawerOpen || state.activeView === 'settings') return;
    const ruleBtn = evt.target.closest('[data-rule]');
    if (ruleBtn && !state.popoverPinned) {
      openRulePopover(ruleBtn, ruleBtn.dataset.rule, false);
    }
  });
  document.addEventListener('mouseout', (evt) => {
    const ruleBtn = evt.target.closest('[data-rule]');
    if (ruleBtn && !state.popoverPinned && !ruleBtn.contains(evt.relatedTarget)) {
      closeRulePopover();
    }
  });
  document.addEventListener('click', (evt) => {
    const ruleBtn = evt.target.closest('[data-rule]');
    if (ruleBtn) {
      evt.stopPropagation();
      openRulePopover(ruleBtn, ruleBtn.dataset.rule, true);
      return;
    }
    if (!evt.target.closest('#rule-popover')) {
      closeRulePopover();
    }
  });
  document.getElementById('popover-close').addEventListener('click', closeRulePopover);

  // 6. 六十四卦典籍藏经阁筛选与详情
  document.getElementById('lib-search').addEventListener('input', (evt) => {
    state.libFilter.query = evt.target.value;
    renderLibraryGrid();
  });
  document.getElementById('lib-palace-filters').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-palace]');
    if (!btn) return;
    state.libFilter.palace = btn.dataset.palace;
    document.querySelectorAll('#lib-palace-filters .filter-chip').forEach((el) => el.classList.toggle('is-active', el === btn));
    renderLibraryGrid();
  });
  document.getElementById('lib-special-filters').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-special]');
    if (!btn) return;
    state.libFilter.special = btn.dataset.special;
    document.querySelectorAll('#lib-special-filters .filter-chip').forEach((el) => el.classList.toggle('is-active', el === btn));
    renderLibraryGrid();
  });
  document.getElementById('lib-grid').addEventListener('click', (evt) => {
    const card = evt.target.closest('[data-hex-num]');
    if (card) openLibraryHexagram(Number(card.dataset.hexNum));
  });
  document.getElementById('lib-detail').addEventListener('click', (evt) => {
    if (evt.target.closest('.btn-lib-mobile-back')) {
      state.mobileLibDetailOpen = false;
      document.getElementById('library-layout').classList.remove('is-mobile-detail-open');
      return;
    }
    const jump = evt.target.closest('[data-jump-hex]');
    if (jump) openLibraryHexagram(Number(jump.dataset.jumpHex));
  });

  // 7. 卦簿主从双栏与手机端列表↔详情交互
  document.getElementById('ledger-mode-filters').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-ledger-mode]');
    if (!btn) return;
    state.ledgerFilter.mode = btn.dataset.ledgerMode;
    document.querySelectorAll('#ledger-mode-filters .filter-chip').forEach((el) => el.classList.toggle('is-active', el === btn));
    loadLedgerReadings();
  });
  document.getElementById('ledger-outcome-filter').addEventListener('change', (evt) => {
    state.ledgerFilter.outcome = evt.target.value;
    loadLedgerReadings();
  });
  let ledgerSearchTimer = null;
  document.getElementById('ledger-search').addEventListener('input', (evt) => {
    state.ledgerFilter.search = evt.target.value;
    window.clearTimeout(ledgerSearchTimer);
    ledgerSearchTimer = window.setTimeout(() => loadLedgerReadings(), 200);
  });

  document.getElementById('ledger-list').addEventListener('click', (evt) => {
    const row = evt.target.closest('[data-ledger-id]');
    if (!row) return;
    state.selectedLedgerId = row.dataset.ledgerId;
    renderLedgerMasterList();
    renderLedgerDetail(state.selectedLedgerId);
    if (window.innerWidth <= 768) {
      state.mobileLedgerDetailOpen = true;
      document.getElementById('ledger-master-detail').classList.add('is-mobile-detail-open');
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  });

  document.getElementById('ledger-detail').addEventListener('click', async (evt) => {
    if (evt.target.closest('.btn-ledger-mobile-back')) {
      state.mobileLedgerDetailOpen = false;
      document.getElementById('ledger-master-detail').classList.remove('is-mobile-detail-open');
      return;
    }
    const openBtn = evt.target.closest('.btn-ledger-open');
    if (openBtn) {
      await openSavedReading(openBtn.dataset.chartId);
      return;
    }
    const delBtn = evt.target.closest('.btn-ledger-del');
    if (delBtn) {
      const chartId = delBtn.dataset.chartId;
      const targetRow = state.readings.find((r) => r.chartId === chartId);
      const confirmed = await openConfirmDialog({
        title: '删除历史卦录',
        message: `确定要从${getStorageLabel()}删除卦录「${targetRow?.benName || chartId}」吗？`,
        detail: `编号：#${chartId}${targetRow?.question ? ` · 占问：${targetRow.question}` : ''}。关联的验卦反馈与 AI 对话记录也将一并移除。`,
        confirmText: '确认删除',
        danger: true
      });
      if (!confirmed) return;
      try {
        if (isBrowserStorageMode()) await state.localClient.deleteReading(chartId);
        else await apiJson(`/api/readings/${encodeURIComponent(chartId)}`, undefined, 'DELETE');
        state.mobileLedgerDetailOpen = false;
        document.getElementById('ledger-master-detail').classList.remove('is-mobile-detail-open');
        showToast(`已从${getStorageLabel()}删除该卦录`);
        await loadLedgerReadings();
        scheduleAutoSync('reading-delete');
      } catch (err) {
        showToast(`删除失败：${err.message}`);
      }
    }
  });

  document.getElementById('btn-migrate-legacy').addEventListener('click', async () => {
    const items = checkLegacyLocalLedger();
    if (!items.length) return;
    try {
      const res = isBrowserStorageMode()
        ? await state.localClient.importReadings(items)
        : await apiJson('/api/readings/import', { items });
      localStorage.removeItem(LEGACY_LEDGER_STORAGE_KEY);
      document.getElementById('ledger-migrate-banner').classList.add('is-hidden');
      showToast(`已成功迁移 ${res.imported ?? items.length} 条旧卦录至${getStorageLabel()}`);
      loadLedgerReadings();
      scheduleAutoSync('legacy-migrate');
    } catch (err) {
      showToast(`迁移失败：${err.message}`);
    }
  });
  document.getElementById('btn-dismiss-legacy').addEventListener('click', () => {
    state.legacyDismissed = true;
    document.getElementById('ledger-migrate-banner').classList.add('is-hidden');
  });

  document.getElementById('btn-ledger-export').addEventListener('click', async () => {
    const confirmed = await openConfirmDialog({
      title: '导出明文卦簿 JSON',
      message: '导出文件是明文，任何拿到文件的人都能读取占问与断语。',
      detail: '需要加密备份时请到设置页使用「数据」卡片。',
      confirmText: '仍然导出',
      danger: true
    });
    if (!confirmed) return;
    try {
      const fullList = await Promise.all(
        state.readings.map((r) => (
          isBrowserStorageMode()
            ? state.localClient.getReading(r.chartId)
            : apiJson(`/api/readings/${encodeURIComponent(r.chartId)}`)
        ))
      );
      saveTextFile(`易道卷宗-卦簿备份-${new Date().toISOString().slice(0, 10)}.json`, 'application/json;charset=utf-8', JSON.stringify(fullList.filter(Boolean), null, 2));
      showToast(`已导出 ${fullList.length} 条卦簿备份`);
    } catch (err) {
      showToast(`导出失败：${err.message}`);
    }
  });

  const importFileInput = document.getElementById('ledger-import-file');
  document.getElementById('btn-ledger-import').addEventListener('click', () => importFileInput.click());
  importFileInput.addEventListener('change', async () => {
    const file = importFileInput.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed)) throw new Error('JSON 根结构必须为数组');
      const res = isBrowserStorageMode()
        ? await state.localClient.importReadings(parsed)
        : await apiJson('/api/readings/import', { items: parsed });
      showToast(`导入成功：入库 ${res.imported ?? 0} 条，跳过 ${res.skipped ?? 0} 条`);
      loadLedgerReadings();
      scheduleAutoSync('ledger-import');
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    } finally {
      importFileInput.value = '';
    }
  });

  // 8. 现代化 AI 配置抽屉与策略中心 AI 模型档案事件
  document.getElementById('ai-preset-bar').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-preset-id]');
    if (btn) applyProviderPresetToForm(btn.dataset.presetId);
  });
  document.getElementById('strategy-ai-preset-bar').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-preset-id]');
    if (btn) openAiDrawer({ presetId: btn.dataset.presetId });
  });
  document.getElementById('ai-cfg-provider').addEventListener('change', syncAiParamChips);
  document.getElementById('ai-cfg-model').addEventListener('input', syncAiParamChips);
  document.getElementById('ai-cfg-context-window').addEventListener('input', syncAiParamChips);

  document.getElementById('ai-ctx-presets').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-ctx-tokens]');
    if (!btn) return;
    document.getElementById('ai-cfg-context-window').value = btn.dataset.ctxTokens;
    syncAiParamChips();
  });
  document.getElementById('ai-reasoning-presets').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-reasoning]');
    if (!btn) return;
    state.aiFormReasoning = btn.dataset.reasoning;
    syncAiParamChips();
  });

  document.getElementById('ai-recommended-models').addEventListener('click', (evt) => {
    const chip = evt.target.closest('[data-pick-model]');
    if (!chip) return;
    document.getElementById('ai-cfg-model').value = chip.dataset.pickModel;
    syncAiParamChips();
  });
  document.getElementById('ai-fetched-models-list').addEventListener('click', (evt) => {
    const chip = evt.target.closest('[data-pick-model]');
    if (!chip) return;
    document.getElementById('ai-cfg-model').value = chip.dataset.pickModel;
    syncAiParamChips();
  });
  document.getElementById('ai-fetched-models-filter').addEventListener('input', (evt) => {
    state.fetchedModelsFilter = evt.target.value;
    renderFetchedModelsList();
  });
  document.getElementById('btn-fetch-models').addEventListener('click', fetchAvailableModels);

  document.getElementById('btn-toggle-apikey').addEventListener('click', () => {
    const input = document.getElementById('ai-cfg-apikey');
    const isPwd = input.type === 'password';
    input.type = isPwd ? 'text' : 'password';
    document.getElementById('btn-toggle-apikey').textContent = isPwd ? '隐藏' : '显示';
  });
  document.getElementById('btn-ai-cfg-reset').addEventListener('click', resetAiConfigForm);

  document.getElementById('ai-config-form').addEventListener('submit', async (evt) => {
    evt.preventDefault();
    const saveBtn = document.getElementById('btn-ai-cfg-save');
    const idVal = document.getElementById('ai-cfg-id').value;
    const ctxVal = Number.parseInt(document.getElementById('ai-cfg-context-window').value, 10);
    const payload = {
      id: idVal ? Number(idVal) : undefined,
      name: document.getElementById('ai-cfg-name').value.trim(),
      provider: document.getElementById('ai-cfg-provider').value,
      baseUrl: document.getElementById('ai-cfg-baseurl').value.trim(),
      apiKey: document.getElementById('ai-cfg-apikey').value.trim() || undefined,
      model: document.getElementById('ai-cfg-model').value.trim(),
      contextWindow: Number.isFinite(ctxVal) && ctxVal >= 4096 ? ctxVal : 1048576,
      reasoningEffort: state.aiFormReasoning || 'auto',
      isActive: document.getElementById('ai-cfg-active').checked
    };

    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    try {
      const saved = isBrowserStorageMode()
        ? { config: await state.localClient.upsertAiConfig(payload) }
        : await apiJson('/api/ai/configs', payload);
      if (saved.config?.id) {
        document.getElementById('ai-cfg-id').value = String(saved.config.id);
        document.getElementById('ai-form-heading').textContent = `编辑配置 · ${saved.config.name}`;
        document.getElementById('ai-cfg-apikey').placeholder = saved.config.apiKey
          ? `已存密钥：${saved.config.apiKey}（留空则保留原密钥）`
          : '留空保留原密钥';
      }
      document.getElementById('ai-cfg-apikey').value = '';
      showToast(`AI 配置「${payload.name}」已保存（${formatTokenShort(payload.contextWindow)}）`);
      await loadAiConfigs();
      scheduleAutoSync('ai-config-save');
    } catch (err) {
      showToast(`保存 AI 配置失败：${err.message}`);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存配置';
    }
  });

  document.getElementById('btn-ai-cfg-test').addEventListener('click', async () => {
    const testBtn = document.getElementById('btn-ai-cfg-test');
    const resultEl = document.getElementById('ai-test-result');
    resultEl.className = 'ai-test-result';
    resultEl.textContent = '正在发送健康探测请求测试模型连通性…';
    const idVal = document.getElementById('ai-cfg-id').value;
    const ctxVal = Number.parseInt(document.getElementById('ai-cfg-context-window').value, 10);
    const payload = {
      id: idVal ? Number(idVal) : undefined,
      configId: idVal ? Number(idVal) : undefined,
      name: document.getElementById('ai-cfg-name').value.trim() || undefined,
      provider: document.getElementById('ai-cfg-provider').value,
      baseUrl: document.getElementById('ai-cfg-baseurl').value.trim(),
      apiKey: document.getElementById('ai-cfg-apikey').value.trim() || undefined,
      model: document.getElementById('ai-cfg-model').value.trim(),
      contextWindow: Number.isFinite(ctxVal) ? ctxVal : 1048576,
      reasoningEffort: state.aiFormReasoning || 'auto'
    };

    testBtn.disabled = true;
    testBtn.textContent = '探测中…';
    try {
      let res;
      if (isBrowserStorageMode()) {
        const stored = idVal ? await state.localClient.getAiConfigById(Number(idVal), { includeSecret: true }) : null;
        res = await probeBrowserDirectAi({ ...payload, apiKey: payload.apiKey || stored?.apiKey || '' }, 'test');
      } else {
        res = await apiJson('/api/ai/test', payload);
      }
      if (res.ok) {
        resultEl.className = 'ai-test-result is-ok';
        resultEl.textContent = `连通成功（${res.latencyMs ?? 0} ms）· 模型：${res.model || payload.model} · 回执：${res.reply || 'OK'}`;
      } else {
        resultEl.className = 'ai-test-result is-err';
        resultEl.textContent = `连通失败（${res.latencyMs ?? 0} ms）：${res.error || '请检查地址、模型名与密钥'}`;
      }
    } catch (err) {
      resultEl.className = 'ai-test-result is-err';
      resultEl.textContent = `连通测试报错：${err.message}`;
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = '测试连通性';
    }
  });

  document.getElementById('ai-drawer-configs-list').addEventListener('click', handleAiConfigCardAction);
  document.getElementById('strategy-ai-configs-list').addEventListener('click', handleAiConfigCardAction);
  document.getElementById('site-announcements-bar')?.addEventListener('click', (evt) => {
    const closeBtn = evt.target.closest('[data-dismiss-ann]');
    if (!closeBtn) return;
    const key = closeBtn.dataset.dismissAnn;
    try {
      const prev = JSON.parse(localStorage.getItem(ANNOUNCEMENT_DISMISSED_KEY) || '{}') || {};
      prev[key] = Date.now();
      const entries = Object.entries(prev).slice(-60);
      localStorage.setItem(ANNOUNCEMENT_DISMISSED_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // 隐私浏览模式下忽略持久化写入
    }
    renderSiteAnnouncements();
  });

  // 9. 策略演进中心（优化/手动微调/提案撤回/版本时间线）与本机 Harness Skill 一键安装事件
  strategyCtrl.bindStrategyEvents();

  document.getElementById('btn-skill-scan').addEventListener('click', () => loadSkillHarnesses());
  document.getElementById('btn-skill-install-detected').addEventListener('click', () => {
    installSkillTargets({ targets: ['detected'] });
  });
  document.getElementById('btn-skill-install-selected').addEventListener('click', () => {
    const selected = [...document.querySelectorAll('#skill-harness-list .skill-target-checkbox:checked')].map((el) => el.value);
    if (!selected.length) {
      showToast('请先勾选至少一个目标 Harness');
      return;
    }
    installSkillTargets({ targets: selected });
  });
  document.getElementById('btn-skill-install-custom').addEventListener('click', () => {
    const customDir = document.getElementById('skill-custom-dir').value.trim();
    if (!customDir) {
      showToast('请输入自定义安装目录路径');
      return;
    }
    installSkillTargets({ customDir });
  });
  document.getElementById('skill-harness-list').addEventListener('click', async (evt) => {
    const card = evt.target.closest('[data-harness-id]');
    if (!card) return;
    const id = card.dataset.harnessId;
    if (evt.target.closest('.btn-skill-install-one')) {
      installSkillTargets({ targets: [id] });
    } else if (evt.target.closest('.btn-skill-uninstall-one')) {
      const targetHarness = (state.skillData?.harnesses || []).find((h) => h.id === id);
      const confirmed = await openConfirmDialog({
        title: '卸载本机 Harness Skill',
        message: `确定要从「${targetHarness?.name || id}」卸载 yijing-divination Skill 吗？`,
        detail: targetHarness?.targetDir ? `目标目录：${targetHarness.targetDir}` : '仅移除易道卷宗 Skill 副本，不影响该工具其他配置。',
        confirmText: '确认卸载',
        danger: true
      });
      if (!confirmed) return;
      uninstallSkillTarget(id);
    }
  });
  document.getElementById('skill-platform-notice').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-copy-cli]');
    if (btn) copyTextToClipboard(btn.dataset.copyCli, '已复制一键安装 CLI 命令');
  });

  // 10. 初始化视觉状态、PWA Service Worker 注册与元数据加载（服务端不可达时自动无感切入离线 IndexedDB 模式）
  renderCoinTray(['待', '待', '待'], false);
  selectSchool('liuyao');
  updateCalendarSummary();
  renderModernAiControls();

  if ('serviceWorker' in navigator && /^https?:$/i.test(window.location.protocol) && window.location.hostname !== 'appassets.androidplatform.net' && !window.__TAURI_INTERNALS__ && !window.__TAURI__) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  try {
    let meta;
    try {
      meta = await apiJson('/api/meta');
      if (!meta?.runtimeMode || (!meta.accessRequired && !Array.isArray(meta.hexagramsSummary))) throw new Error('不是易道卷宗服务');
      state.backendAvailable = true;
      state.runtimeMode = meta.runtimeMode;
      state.authPolicy = meta.policy || null;
      state.accessPass = meta.accessPass || null;
      state.accessGateRequired = Boolean(meta.accessRequired);
      state.clientServer = resolveClientServerSettings({
        platform: window.__YIJING_PLATFORM__, runtimeMode: state.runtimeMode, origin: window.location.origin,
        defaultServerUrl: normalizeServerUrl(meta.cloudServerUrl || ''), desktopSettings: meta.clientServer
      });
      state.cloudServerUrl = state.clientServer.serverUrl;
      state.supportsLocalHarnessInstall = meta.supportsLocalHarnessInstall === true
        && (meta.runtimeMode === 'desktop' || meta.runtimeMode === 'local-app')
        && window.__YIJING_PLATFORM__ !== 'android-apk';
      if (meta.auth?.authenticated && meta.auth.user) {
        state.storagePrefs = saveStoragePrefs({ user: meta.auth.user });
      } else if (!meta.sync?.connected && (state.storagePrefs.token || state.storagePrefs.user)) {
        state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', lastSyncedAt: '', pendingSyncCount: 0 });
        state.localClient = createLocalDataClient();
      }
      if (meta.sync) state.serverSyncState = meta.sync;

      if (meta.accessRequired) {
        const urlAccess = parseUrlAccessCode();
        const urlInvite = parseUrlInviteCode();
        openSiteAccessGate({
          accessCode: urlAccess,
          inviteCode: urlInvite
        });
        if (urlInvite) {
          fetchAuthPolicy(urlInvite).catch(() => {});
        }
        return;
      }
      document.body.classList.remove('is-access-gated');
    } catch {
      state.backendAvailable = false;
      state.runtimeMode = 'offline';
      state.supportsLocalHarnessInstall = false;
      meta = await getOfflineMeta();
      let defaultServerUrl = '';
      try {
        const cfgRes = await fetch('./app-config.json', { cache: 'no-store' });
        if (cfgRes.ok) {
          const appCfg = await cfgRes.json();
          if (appCfg?.appVersion) state.appVersion = String(appCfg.appVersion).trim();
          if (window.__YIJING_PLATFORM__ === 'android-apk') {
            defaultServerUrl = normalizeServerUrl(appCfg?.cloudServerUrl || '');
          }
        }
      } catch {
        // 纯本地环境无 app-config.json 时忽略
      }
      state.clientServer = resolveClientServerSettings({
        platform: window.__YIJING_PLATFORM__, runtimeMode: state.runtimeMode,
        origin: window.location.origin, defaultServerUrl
      });
      state.cloudServerUrl = state.clientServer.serverUrl;
    }

    renderClientServerSettings();
    document.querySelector('[data-strategy-tab="skill"]').classList.toggle('is-hidden', !state.supportsLocalHarnessInstall);

    const desktopSync = (state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app') && meta.sync?.connected ? meta.sync : null;
    const accountServer = desktopSync?.remoteUrl || (state.backendAvailable ? window.location.origin : (state.cloudServerUrl || state.storagePrefs.accountServer || window.location.origin));
    if (state.storagePrefs.accountServer && state.storagePrefs.accountServer !== accountServer) {
      state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', lastSyncedAt: '', pendingSyncCount: 0 });
    }
    if (desktopSync) state.storagePrefs = saveStoragePrefs({ accountServer, user: desktopSync.user, token: '' });
    state.localClient = createLocalDataClient(accountServer, state.storagePrefs.user?.id);

    const presetsList = Array.isArray(meta.providerPresets)
      ? meta.providerPresets
      : (meta.providerPresets && typeof meta.providerPresets === 'object' ? Object.values(meta.providerPresets) : FALLBACK_PROVIDER_PRESETS);

    state.meta = {
      ...state.meta,
      ...meta,
      feedbackTags: Array.isArray(meta.feedbackTags) && meta.feedbackTags.length ? meta.feedbackTags : DEFAULT_FEEDBACK_TAGS,
      feedbackTagsByMode: meta.feedbackTagsByMode && typeof meta.feedbackTagsByMode === 'object' ? meta.feedbackTagsByMode : FEEDBACK_TAGS_BY_MODE,
      feedbackTagGuide: meta.feedbackTagGuide && typeof meta.feedbackTagGuide === 'object' ? meta.feedbackTagGuide : FEEDBACK_TAG_GUIDE,
      customYongshenOptions: Array.isArray(meta.customYongshenOptions) && meta.customYongshenOptions.length ? meta.customYongshenOptions : CUSTOM_YONGSHEN_OPTIONS,
      providerPresets: presetsList.length ? presetsList : FALLBACK_PROVIDER_PRESETS,
      aiPresets: {
        contextWindows: meta.aiPresets?.contextWindows?.length ? meta.aiPresets.contextWindows : DEFAULT_AI_PRESETS.contextWindows,
        reasoningEfforts: meta.aiPresets?.reasoningEfforts?.length ? meta.aiPresets.reasoningEfforts : DEFAULT_AI_PRESETS.reasoningEfforts
      },
      immutableLaws: Array.isArray(meta.immutableLaws) ? meta.immutableLaws : []
    };

    if (isBrowserStorageMode()) {
      state.activeStrategy = await state.localClient.getActiveStrategy();
    } else {
      if (meta.aiStatus) state.aiStatus = meta.aiStatus;
      if (meta.activeStrategy) state.activeStrategy = meta.activeStrategy;
    }
    state.announcements = Array.isArray(meta.announcements) ? meta.announcements : [];
    renderSiteAnnouncements();

    if (state.activeStrategy) {
      syncCastDefaultsFromStrategy({ applyMode: true });
    }

    const customYsEl = document.getElementById('custom-primary-yongshen');
    if (customYsEl) {
      customYsEl.innerHTML = (state.meta.customYongshenOptions || CUSTOM_YONGSHEN_OPTIONS)
        .map((opt) => `<option value="${escapeHtml(opt.id)}"${opt.id === state.customPrimaryYongshen ? ' selected' : ''}>${escapeHtml(opt.label)}</option>`)
        .join('');
    }

    renderCategoryGrid();
    updateCastInquiryHelpers();
    updateCastStrategyHint();

    if (Array.isArray(state.meta.classics) && state.meta.classics.length) {
      document.getElementById('classics-summary-count').textContent = `${state.meta.classics.length} 部正统文献`;
      document.getElementById('meta-classics-list').innerHTML = state.meta.classics
        .slice(0, 8)
        .map((b) => `<li>${escapeHtml(b.title)}（${escapeHtml(b.author)}）</li>`)
        .join('');
    }

    document.getElementById('lib-palace-filters').innerHTML = PALACE_NAMES
      .map((p) => `<button type="button" class="filter-chip${p === state.libFilter.palace ? ' is-active' : ''}" data-palace="${p}">${p === '全部' ? '全部八宫' : `${p}宫`}</button>`)
      .join('');

    renderModernAiControls();
    renderLibraryGrid();
    refreshAccountStatus();
    await loadAiConfigs();
    checkLegacyLocalLedger();
    runHealthProbe({ silent: true, autoSyncOnRecover: true });
    if (state.backendAvailable || state.cloudServerUrl) {
      window.clearInterval(state.connection.healthTimer);
      state.connection.healthTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          runHealthProbe({ silent: true, autoSyncOnRecover: false });
        }
      }, 45000);
      window.clearInterval(state.connection.autoSyncPollTimer);
      state.connection.autoSyncPollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          executeSilentAutoSync('poll');
        }
      }, 60000);
    }

    // URL 邀请码或访问码自动接管（?invite=CODE / ?access=CODE）：未登录且未持访问通行证时引导验证
    const urlInvite = parseUrlInviteCode();
    const urlAccess = parseUrlAccessCode();
    if (urlAccess && !getActiveUser() && !state.accessPass && state.authPolicy?.allowAccessCode) {
      openSiteAccessGate({ tab: 'access', accessCode: urlAccess });
    } else if (urlInvite && !getActiveUser()) {
      state.pendingUrlInviteCode = urlInvite;
      await openAccountDrawer({ authMode: 'register', inviteCode: urlInvite });
    } else if (isCurrentUserAdmin()) {
      switchView('admin', 'users');
    } else if (getActiveUser()) {
      scheduleAutoSync('startup', 800);
    }
  } catch (err) {
    showToast(`加载元数据失败：${err.message}`);
  }
}

/**
 * 响应 Tauri 2 原生顶部菜单栏与系统托盘派发的快捷动作，零侵入联动主视图切换与侧边抽屉。
 * @param {'view-cast'|'view-workbench'|'view-library'|'view-ledger'|'view-strategy'|'view-admin'|'open-ai'|'open-account'|'open-skill-install'} action - 原生菜单或托盘动作标识。
 * @returns {boolean|Promise<void>} 动作是否命中处理或异步抽屉打开 Promise。
 */
export function handleDesktopAction(action) {
  if (action === 'open-skill-install' && !state.supportsLocalHarnessInstall) return false;
  if (action === 'open-ai') return openAiDrawer();
  if (action === 'open-account') return openAccountDrawer();

  const viewMap = {
    'view-cast': 'cast',
    'view-workbench': 'workbench',
    'view-library': 'library',
    'view-ledger': 'ledger',
    'view-strategy': 'strategy',
    'view-admin': 'admin'
  };
  const targetView = action === 'open-skill-install' ? 'strategy' : viewMap[action];
  if (!targetView) return false;

  if (state.aiDrawerOpen) closeAiDrawer();
  if (state.accountDrawerOpen) closeAccountDrawer();
  switchView(targetView, action === 'open-skill-install' ? 'skill' : undefined);
  return true;
}

window.__yijingDesktopAction = handleDesktopAction;

initApp();
