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
  loadStoragePrefs,
  normalizeServerUrl,
  probeServerHealth,
  saveStoragePrefs,
  STORAGE_PREFS_KEY,
  syncWithAccountServer
} from './local-store.js';
import {
  buildOfflineLocalInterpretation,
  castOfflineSingleStep,
  divineOffline,
  exportOfflineChartHtml,
  getOfflineHexagramDetail,
  getOfflineMeta,
  OFFLINE_PROVIDER_PRESETS,
  probeBrowserDirectAi,
  streamBrowserDirectAi
} from './offline-engine.js';

const LEGACY_LEDGER_STORAGE_KEY = 'yijing_divination_ledger_v1';
const THEME_STORAGE_KEY = 'yijing_divination_theme_v1';
const SIDEBAR_STORAGE_KEY = 'yijing_sidebar_collapsed_v1';

const VIEW_META = {
  cast: { title: '诚心起卦', sub: '京房六爻 · 梅花易数 · 周易古筮' },
  workbench: { title: '排盘解卦', sub: '左盘右断 · 规则证据链 · AI 同盘追问' },
  library: { title: '六十四卦典籍', sub: '《周易》本经十翼 · 八宫世应 · 静态纳甲' },
  ledger: { title: '卦簿与验卦', sub: '历史卦录归档 · 结构化验卦复盘' },
  strategy: { title: '策略演进', sub: '验卦洞察 · 古法铁律 · AI 策略自优化' },
  admin: { title: '管理后台', sub: '多用户治理 · 数据稽核 · 选定样本定向决策更新' }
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
  'auth.register': { label: '账号注册', tone: 'auth' },
  'auth.register_pending': { label: '注册待审', tone: 'auth' },
  'auth.logout': { label: '退出登录', tone: 'auth' },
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
  'admin.settings_update': { label: '更新注册策略', tone: 'strategy' },
  'admin.user_create': { label: '新建用户', tone: 'auth' },
  'admin.user_update': { label: '变更用户', tone: 'strategy' },
  'admin.user_approve': { label: '审核通过', tone: 'auth' },
  'admin.user_reject': { label: '审核驳回', tone: 'danger' },
  'admin.user_sessions_revoke': { label: '强踢用户会话', tone: 'danger' },
  'admin.user_export': { label: '导出用户数据', tone: 'sync' },
  'admin.user_data_clear': { label: '清理用户数据', tone: 'danger' },
  'admin.user_delete': { label: '删除用户', tone: 'danger' },
  'admin.reading_delete': { label: '删除卦录', tone: 'danger' },
  'admin.reading_batch_delete': { label: '批量删卦录', tone: 'danger' },
  'admin.readings_export': { label: '导出所选卦录', tone: 'sync' },
  'admin.strategy_optimize': { label: '生成定向提案', tone: 'strategy' },
  'admin.strategy_rollback': { label: '回退定向策略', tone: 'strategy' },
  'admin.strategy_apply': { label: '下发定向策略', tone: 'strategy' },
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
  auto: '自动',
  low: '轻度',
  medium: '均衡',
  high: '深度',
  off: '关闭'
};

const ENUM_LABELS = {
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

const POSITIVE_FEEDBACK_TAGS = new Set(['用神准确', '应期准确', '细节精准']);

const DEFAULT_FEEDBACK_TAGS = [
  '用神准确', '用神偏差', '应期准确', '应期偏早', '应期偏晚',
  '忽视空破', '忽视进退神', '忽视飞伏', '断语含糊', '过于乐观',
  '过于悲观', '流派不合', '细节精准'
];

const DEFAULT_AI_PRESETS = {
  contextWindows: [
    { id: '1m', label: '1M', tokens: 1048576, note: '超长上下文（Gemini / GPT-4.1+ / Qwen-Long 等）' },
    { id: '512k', label: '512K', tokens: 524288, note: '长文档与全量历史验卦参考' },
    { id: '256k', label: '256K', tokens: 262144, note: '高容量主流旗舰档位' },
    { id: '128k', label: '128K', tokens: 131072, note: '标准现代主流档位（DeepSeek / Kimi / GLM 等）' },
    { id: '64k', label: '64K', tokens: 65536, note: '轻量高速或中小型模型' },
    { id: '32k', label: '32K', tokens: 32768, note: '本地 Ollama / 紧凑窗口' }
  ],
  reasoningEfforts: [
    { id: 'auto', label: '自动', note: '遵循模型默认推理策略' },
    { id: 'low', label: '轻度', note: '快速响应、简洁直断' },
    { id: 'medium', label: '均衡', note: '兼顾速度与卦理推演深度' },
    { id: 'high', label: '深度', note: '充分推演动变、飞伏与应期' },
    { id: 'off', label: '关闭', note: '禁用扩展思考、直出结果' }
  ]
};

const FALLBACK_PROVIDER_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-reasoner', recommendedModels: ['deepseek-reasoner', 'deepseek-chat'], defaultContextWindow: 131072, defaultReasoningEffort: 'auto' },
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
  aiConfigs: [],
  analytics: null,
  mode: 'liuyao',
  method: 'coins',
  category: 'wealth',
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
  cloudServerUrl: '',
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
  accountDrawerOpen: false,
  accountDrawerSettleTimer: null,
  accountSessions: [],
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
    reviews: [],
    reviewsPendingCount: 0,
    invites: [],
    invitesActiveCount: 0,
    invitesTotal: 0,
    recentlyCreatedInvites: [],
    readings: [],
    readingsTotal: 0,
    optimizations: [],
    auditLogs: [],
    auditTotal: 0,
    userFilter: {
      search: '',
      role: '',
      status: ''
    },
    reviewFilter: {
      status: 'pending',
      search: ''
    },
    inviteFilter: {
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
    expandedVerifyChartKey: null
  }
};

/**
 * 根据运行环境与登录态全自动判定数据存储路由：
 * 纯离线/APK 走本机浏览器存储；桌面软件版走本机数据库；
 * Web 服务未登录时静默走本机浏览器存储，登录后自动切换至服务端账号库。
 * @returns {boolean} true 表示读写走浏览器本地存储与离线引擎，false 表示走服务端或桌面本机数据库。
 */
export function isBrowserStorageMode() {
  if (!state.backendAvailable || window.__YIJING_PLATFORM__ === 'android-apk') return true;
  if (state.runtimeMode === 'desktop' || state.runtimeMode === 'local-app') return false;
  return !state.storagePrefs.user;
}

/**
 * 获取当前生效存储位置的自然中文轻提示标签（不向终端用户暴露底层引擎名词）。
 * @returns {string} 存储位置标签。
 */
export function getStorageLabel() {
  if (isBrowserStorageMode()) return '本机暂存';
  if (state.storagePrefs.user || state.serverSyncState?.connected) return '云端账号';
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
 * 在检测到登录凭证失效（HTTP 401）时平滑回退至未登录态并完整保留本机记录。
 * @returns {void}
 */
export function handleAuthExpiredSession() {
  if (!state.storagePrefs.token && !state.storagePrefs.user) return;
  state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', lastSyncedAt: '', pendingSyncCount: 0 });
  state.localClient = createLocalDataClient();
  state.accountStats = null;
  state.accountInvitesData = null;
  state.accountSessions = [];
  state.aiConfigsLoaded = false;
  resetAdminRuntimeState();
  refreshAccountStatus();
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
  const sameAccountServer = !state.storagePrefs.accountServer || state.storagePrefs.accountServer === window.location.origin;
  const authToken = opts.token !== undefined
    ? opts.token
    : (!isAbsolute && sameAccountServer && !state.serverSyncState?.connected ? state.storagePrefs.token : '');
  if (authToken && state.storagePrefs.accountServer
      && new URL(url, window.location.href).origin !== new URL(state.storagePrefs.accountServer).origin) {
    throw new Error('账号服务器与请求地址不一致，请检查云端地址后重试');
  }
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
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
      const msg = notifyRateLimit(waitSec);
      const err = new Error(msg);
      err.status = 429;
      err.retryAfterSec = waitSec;
      throw err;
    }
    if (res.status === 413) {
      const err = new Error('提交内容超出服务端体积上限（2MB），请精简后再试');
      err.status = 413;
      throw err;
    }
    if (res.status === 401) {
      const isAuthEntry = /\/api\/auth\/(login|register)/.test(url);
      if (!isAuthEntry && !opts.skipAuthReset && state.storagePrefs.token === requestSession) {
        handleAuthExpiredSession();
      }
      const err = new Error(isAuthEntry ? (data.error || '用户名或密码错误') : '登录凭证已失效，请重新登录');
      err.status = 401;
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
 * 同步顶栏精简 AI 状态胶囊、抽屉激活摘要、起卦页自动 AI 提示与工作台徽标。
 * @returns {void}
 */
export function refreshHeaderStatus() {
  const ai = state.aiStatus || {};
  const ctxShort = formatTokenShort(ai.contextWindow || 1048576);
  const reasoningLabel = REASONING_LABELS[ai.reasoningEffort || 'auto'] || '自动';
  const ver = state.activeStrategy?.version || 1;

  document.getElementById('masthead-ai-dot').classList.toggle('is-online', Boolean(ai.configured));
  document.getElementById('masthead-ai-label').textContent = ai.configured && ai.model
    ? `${ai.model} · ${ctxShort}`
    : '配置 AI';
  document.getElementById('masthead-strategy-badge').textContent = `v${ver}`;

  const drawerBadge = document.getElementById('ai-drawer-active-badge');
  drawerBadge.textContent = ai.configured
    ? `${ai.name || ai.provider} · ${ai.model} · ${ctxShort} · 思考:${reasoningLabel}`
    : '当前未激活外部模型（可一键配置或改用本地策略推演）';

  const autoAiHint = document.getElementById('cast-auto-ai-hint');
  autoAiHint.textContent = ai.configured
    ? `当前模型 ${ai.model}（${ctxShort} / 思考:${reasoningLabel}）已就绪，排盘后自动流式直解`
    : '未配外部 AI 时可点顶栏「配置 AI」，或自动采用本地策略推演';

  updateCastStrategyHint();
  if (state.currentChart) {
    const stratVer = state.currentChart.strategy?.version || ver;
    const headerKey = `${state.currentChart.chartId}|${stratVer}|${Boolean(ai.configured)}|${ai.model || ''}|${ctxShort}|${reasoningLabel}`;
    if (headerKey !== state.lastReadingHeaderKey) {
      renderAiReadingPanel();
    }
  }
}

/**
 * 根据当前激活策略的占类流派推荐，在「诚心起卦」页渲染非强制策略提示条。
 * @returns {void}
 */
export function updateCastStrategyHint() {
  const hintEl = document.getElementById('cast-strategy-hint');
  const preferredMap = state.activeStrategy?.config?.castingStrategy?.categoryPreferredMode;
  const recommendedMode = preferredMap ? preferredMap[state.category] : null;

  if (!recommendedMode || !SCHOOL_CONFIG[recommendedMode]) {
    hintEl.classList.add('is-hidden');
    hintEl.innerHTML = '';
    return;
  }

  const catObj = state.meta.categories.find((c) => c.id === state.category);
  const catLabel = catObj ? catObj.name : state.category;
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
 * 根据实时网络态、`/api/health` 探针延迟、限流倒计时与待同步条数更新侧栏底部状态胶囊与用户中心顶部实时同步状态。
 * @returns {void}
 */
export function updateConnectionStatusUi() {
  const cardEl = document.getElementById('sidebar-status-card');
  const dotEl = document.getElementById('sidebar-status-dot');
  const textEl = document.getElementById('sidebar-status-text');
  const liveBadgeEl = document.getElementById('account-live-sync-badge');
  const liveDotEl = document.getElementById('account-live-sync-dot');
  const liveTextEl = document.getElementById('account-live-sync-text');
  if (!cardEl || !dotEl || !textEl) return;

  const conn = state.connection;
  const activeUser = getActiveUser();
  const isAdmin = isCurrentUserAdmin();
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
      const prefix = state.serverSyncState?.connected
        ? '云端自动同步中'
        : (isAdmin ? '云端实时同步中' : '云端实时同步中');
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
  if (!activeUser || state.connection.autoSyncing || !state.connection.online) {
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
      const syncRes = await apiJson('/api/sync/run', { syncAiKeys: state.storagePrefs.syncAiKeys });
      const syncedAt = syncRes.serverTime || new Date().toISOString();
      stats = syncRes.stats || stats;
      state.serverSyncState = { ...state.serverSyncState, lastSyncedAt: syncedAt };
      state.storagePrefs = saveStoragePrefs({ lastSyncedAt: syncedAt, pendingSyncCount: 0 });
    } else if (state.storagePrefs.token) {
      const base = state.backendAvailable ? '' : state.cloudServerUrl;
      const token = state.storagePrefs.token;
      const res = await syncWithAccountServer({
        localClient: state.localClient,
        serverUrl: base,
        token: state.storagePrefs.token,
        since: '',
        pullSince: state.storagePrefs.lastSyncedAt,
        syncAiKeys: state.storagePrefs.syncAiKeys,
        maxRetries: 3
      });
      stats = res.stats || stats;
      if (state.storagePrefs.token === token) {
        state.storagePrefs.lastSyncedAt = res.serverTime;
        state.storagePrefs.pendingSyncCount = 0;
      }
    }

    if (state.storagePrefs.token === syncSession && (isDesktopRemote || isOfflineCloud)) {
      state.activeStrategy = isDesktopRemote
        ? (await apiJson('/api/strategy/current')).strategy
        : await state.localClient.getActiveStrategy();
      if (state.activeView === 'strategy') await loadStrategyCenter();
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
  const onlineNow = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  state.connection.online = onlineNow;

  const canReachServer = state.backendAvailable || Boolean(state.cloudServerUrl) || /^https?:$/i.test(window.location.protocol);
  if (!onlineNow || !canReachServer) {
    state.connection.serverHealthy = false;
    updateConnectionStatusUi();
    if (!silent) showToast(onlineNow ? '当前为纯单机离线本机暂存模式' : '当前处于离线状态，所有记录自动暂存于本机');
    return { ok: false, latencyMs: 0 };
  }

  const base = state.backendAvailable ? '' : state.cloudServerUrl;
  const res = await probeServerHealth(base);
  state.connection.serverHealthy = res.ok;
  state.connection.latencyMs = res.ok ? res.latencyMs : 0;
  if (res.ok && res.data) {
    state.connection.healthData = res.data;
    if (!state.backendAvailable && !base) state.backendAvailable = true;
  }
  updateConnectionStatusUi();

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
  const dot = document.getElementById('masthead-account-dot');
  const label = document.getElementById('masthead-account-label');
  if (activeUser) {
    const displayName = activeUser.displayName || activeUser.username || '易友';
    btn.classList.add('is-logged-in');
    btn.title = '用户中心';
    btn.setAttribute('aria-label', `用户中心：${displayName}`);
    dot.classList.remove('is-hidden');
    label.textContent = displayName;
  } else {
    btn.classList.remove('is-logged-in');
    btn.title = '登录 / 注册';
    btn.setAttribute('aria-label', '登录');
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

  document.getElementById('account-drawer-title').textContent = activeUser ? '用户中心' : '登录 / 注册';
  document.getElementById('account-drawer-sub').textContent = activeUser
    ? (isAdmin ? '当前为系统管理员账号 · 全站治理与无感云端同步已就绪' : '已登录云端账号 · 所有卦录、验卦与策略无感自动同步')
    : (isDesktop
      ? '未登录时记录自动保存于本机数据库，登录后自动无感同步至云端'
      : '未登录时记录自动保存于本机浏览器，登录后自动无感同步至云端');

  const guestPanel = document.getElementById('account-guest-panel');
  const userPanel = document.getElementById('account-user-panel');
  guestPanel.classList.toggle('is-hidden', Boolean(activeUser));
  userPanel.classList.toggle('is-hidden', !activeUser);

  if (activeUser) {
    const displayName = activeUser.displayName || activeUser.username || '易友';
    document.getElementById('account-avatar').textContent = displayName.slice(0, 1).toUpperCase();
    document.getElementById('account-user-name').textContent = displayName;
    document.getElementById('account-user-meta').textContent = `@${activeUser.username || ''}${activeUser.email ? ` · ${activeUser.email}` : ''}`;
    document.getElementById('account-sync-ai-keys').checked = Boolean(prefs.syncAiKeys);
    document.getElementById('profile-display-name').value = displayName;
    document.getElementById('profile-email').value = activeUser.email || '';
    document.getElementById('profile-bio').value = activeUser.bio || '';
    renderAccountOverviewPanel();
  }

  if (!isAdmin && state.activeView === 'admin') {
    resetAdminRuntimeState();
    switchView('cast');
  }
}

/**
 * 切换 FlClash 风格左侧导航栏的展开与收起状态，并记住偏好至浏览器本地存储。
 * @param {boolean} collapsed - true 为紧凑图标栏（68px），false 为展开图文栏（204px）。
 * @param {boolean} [persist=true] - 是否写入 localStorage 持久化。
 * @returns {void}
 */
export function applySidebarCollapsed(collapsed, persist = true) {
  state.sidebarCollapsed = Boolean(collapsed);
  document.getElementById('app-shell').classList.toggle('is-sidebar-collapsed', state.sidebarCollapsed);
  const toggleBtn = document.getElementById('btn-sidebar-toggle');
  toggleBtn.setAttribute('aria-expanded', String(!state.sidebarCollapsed));
  toggleBtn.title = state.sidebarCollapsed ? '展开侧栏' : '收起侧栏';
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
    loadStrategyCenter();
  } else if (nextView === 'admin') {
    if (subTab) switchAdminTab(subTab, false);
    loadAdminDashboard();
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
 * 切换策略演进中心四大子页签（验卦洞察与优化 / 策略版本与铁律 / AI 模型档案 / Skill 安装）。
 * @param {'optimize'|'versions'|'models'|'skill'} tabId - 目标子页签标识。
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
  if (tabId === 'skill') {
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
  document.getElementById('ai-reasoning-badge').textContent = reasonObj ? reasonObj.label : (REASONING_LABELS[reasoning] || '自动');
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
 * 同步渲染抽屉内与策略页「AI 模型档案」子页签中的已存 AI 配置列表。
 * @returns {void}
 */
export function renderAiConfigLists() {
  const drawerList = document.getElementById('ai-drawer-configs-list');
  const strategyList = document.getElementById('strategy-ai-configs-list');
  const snapshot = JSON.stringify(state.aiConfigs);
  if (drawerList.dataset.snapshot === snapshot && drawerList.childElementCount > 0 && strategyList.childElementCount > 0) {
    return;
  }
  drawerList.dataset.snapshot = snapshot;

  if (!state.aiConfigs.length) {
    drawerList.innerHTML = '<div class="ai-empty-hint">暂无已存档案，点击下方服务商预设即可快速配置。</div>';
    strategyList.innerHTML = '<div class="ai-empty-hint">尚未保存外部 AI 配置。点击上方常用服务商预设或「新增 AI 模型配置」，在侧滑抽屉中一键配置 1M/512K 上下文、在线拉取模型与思考深度。</div>';
    return;
  }

  drawerList.innerHTML = state.aiConfigs.map((cfg) => {
    const ctxShort = formatTokenShort(cfg.contextWindow ?? 1048576);
    const reasonLbl = REASONING_LABELS[cfg.reasoningEffort || 'auto'] || '自动';
    return `<div class="drawer-cfg-item${cfg.isActive ? ' is-active-cfg' : ''}" data-cfg-id="${escapeHtml(cfg.id)}">`
      + `<div class="drawer-cfg-info">`
      + `<div class="drawer-cfg-title">`
      + `<span>${escapeHtml(cfg.name)}</span>`
      + (cfg.isActive ? '<span class="verify-status-pill is-accurate">激活</span>' : '')
      + `</div>`
      + `<div class="drawer-cfg-sub">${escapeHtml(cfg.provider)} · ${escapeHtml(cfg.model)} · ${ctxShort} · 思考:${reasonLbl}</div>`
      + `</div>`
      + `<div class="drawer-cfg-btns">`
      + (!cfg.isActive ? `<button type="button" class="btn-primary-sm btn-xs btn-cfg-activate">激活</button>` : '')
      + `<button type="button" class="btn-outline btn-xs btn-cfg-edit">编辑</button>`
      + `<button type="button" class="btn-ghost btn-xs btn-cfg-delete">删</button>`
      + `</div>`
      + `</div>`;
  }).join('');

  strategyList.innerHTML = state.aiConfigs.map((cfg) => {
    const ctxShort = formatTokenShort(cfg.contextWindow ?? 1048576);
    const reasonLbl = REASONING_LABELS[cfg.reasoningEffort || 'auto'] || '自动';
    return `<div class="ai-cfg-card${cfg.isActive ? ' is-active-cfg' : ''}" data-cfg-id="${escapeHtml(cfg.id)}">`
      + `<div class="ai-cfg-head">`
      + `<span class="ai-cfg-name">${escapeHtml(cfg.name)}</span>`
      + (cfg.isActive ? '<span class="verify-status-pill is-accurate">当前激活</span>' : '<span class="cat-pill">备用档位</span>')
      + `</div>`
      + `<div class="ai-cfg-badges">`
      + `<span class="rule-tag tone-info">${escapeHtml(cfg.provider)}</span>`
      + `<span class="rule-tag tone-good">上下文 ${ctxShort}</span>`
      + `<span class="rule-tag tone-ochre">思考 ${reasonLbl}</span>`
      + `</div>`
      + `<div class="ai-cfg-meta">`
      + `<div>模型：<strong>${escapeHtml(cfg.model)}</strong></div>`
      + `<div>地址：${escapeHtml(cfg.baseUrl || '（默认/本地）')}</div>`
      + `<div>密钥：${escapeHtml(cfg.apiKey || (cfg.hasApiKey ? '已安全存录' : '未配置密钥'))}</div>`
      + `</div>`
      + `<div class="ai-cfg-actions">`
      + `<button type="button" class="btn-outline btn-cfg-edit">在抽屉编辑</button>`
      + `<button type="button" class="btn-outline btn-cfg-test-one">测试连通</button>`
      + (!cfg.isActive ? `<button type="button" class="btn-primary-sm btn-cfg-activate">设为激活</button>` : '')
      + `<button type="button" class="btn-ghost btn-cfg-delete">删除</button>`
      + `</div>`
      + `</div>`;
  }).join('');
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
    state.aiStatus = active
      ? {
          configured: active.provider !== 'local-rule' && (!preset?.requiresApiKey || Boolean(active.hasApiKey)),
          provider: active.provider,
          model: active.model || '',
          name: active.name || '',
          contextWindow: active.contextWindow || 1048576,
          reasoningEffort: active.reasoningEffort || 'auto'
        }
      : { configured: false, provider: '', model: '', name: '', contextWindow: 1048576, reasoningEffort: 'auto' };
    renderAiConfigLists();
    refreshHeaderStatus();
    return;
  }

  const configsRes = await apiJson('/api/ai/configs');
  state.aiConfigs = Array.isArray(configsRes.items) ? configsRes.items : [];
  state.aiConfigsLoaded = true;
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

  if (options.presetId) {
    applyProviderPresetToForm(options.presetId);
  } else if (options.configId) {
    const found = state.aiConfigs.find((c) => Number(c.id) === Number(options.configId));
    if (found) populateAiFormFromConfig(found);
  } else if (options.fresh) {
    resetAiConfigForm();
  } else {
    const activeCfg = state.aiConfigs.find((c) => c.isActive);
    if (activeCfg && !document.getElementById('ai-cfg-id').value && !document.getElementById('ai-cfg-name').value) {
      populateAiFormFromConfig(activeCfg);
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
 * 拉取全站注册与邀请政策（可选附带邀请码实时预检），并驱动注册表单与受邀横幅动态渲染。
 * @param {string} [inviteCode=''] - 可选待预检的邀请码。
 * @returns {Promise<{policy: object|null, invitePreview: object|null}>} 策略与邀请码预检结果。
 */
export async function fetchAuthPolicy(inviteCode = '') {
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
  if (!state.backendAvailable && !base) {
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
  return { policy: state.authPolicy, invitePreview: state.invitePreview };
}

/**
 * 实时评估注册密码强度并更新三段式密码强度指示条。
 * @param {string} pwd - 当前输入密码。
 * @returns {void}
 */
export function evaluatePasswordStrength(pwd) {
  const box = document.getElementById('auth-pwd-strength');
  const labelEl = document.getElementById('auth-pwd-strength-label');
  if (!box || !labelEl) return;

  const isReg = state.authMode === 'register';
  box.classList.toggle('is-hidden', !isReg);
  if (!isReg) return;

  const val = String(pwd || '');
  let level = 0;
  if (val.length >= 6) {
    level = 1;
    const variety = [/[a-z]/.test(val), /[A-Z]/.test(val), /\d/.test(val), /[^a-zA-Z0-9]/.test(val)].filter(Boolean).length;
    if (val.length >= 8 && variety >= 2) level = 2;
    if (val.length >= 10 && variety >= 3) level = 3;
  }

  const levelMeta = [
    { text: '密码强度：至少 6 位', cls: '' },
    { text: '密码强度：弱（建议混合数字与字母）', cls: 'is-weak' },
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
  else if (nextTab === 'sessions') loadAccountSessions();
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

  metaEl.innerHTML =
    `<div class="sync-meta-row"><span>注册时间</span><strong class="mono-text">${escapeHtml(createdStr)}</strong></div>`
    + `<div class="sync-meta-row"><span>上次登录</span><strong class="mono-text">${escapeHtml(lastLoginStr)}</strong></div>`
    + `<div class="sync-meta-row"><span>累计登录</span><strong class="mono-text">${escapeHtml(loginCount)} 次</strong></div>`
    + `<div class="sync-meta-row"><span>邀请来源</span><strong>${escapeHtml(inviterText)}</strong></div>`
    + (user.bio ? `<div class="account-bio-preview">${escapeHtml(user.bio)}</div>` : '');
}

/**
 * 打开右侧滑出「登录 / 用户中心抽屉」（首开前预渲染防 CLS、零毛玻璃滤镜、零闪烁，并支持自动接管邀请注册）。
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
    if (options.inviteCode) {
      document.getElementById('auth-invite-code').value = options.inviteCode;
    }
    if (options.authMode) {
      setAuthFormMode(options.authMode);
    }
  } else if (options.accountTab) {
    switchAccountTab(options.accountTab, false);
  }

  refreshAccountStatus();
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
 * 关闭右侧滑出「登录 / 用户中心抽屉」。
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
 * 处理账号登录或动态策略注册提交（支持邀请码、注册备注、待审核回执与账户审核/禁用状态精确提示）。
 * @param {Event} evt - 表单提交事件。
 * @returns {Promise<void>}
 */
export async function handleAuthSubmit(evt) {
  evt.preventDefault();
  const submitBtn = document.getElementById('btn-auth-submit');
  const msgEl = document.getElementById('auth-form-msg');
  const password = document.getElementById('auth-password').value;
  const passwordConfirm = document.getElementById('auth-password-confirm').value;
  const claimLocalData = document.getElementById('auth-claim-local').checked;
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
    if (password.length < 6) {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = '密码长度至少为 6 位';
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

  submitBtn.disabled = true;
  msgEl.className = 'ai-test-result';
  msgEl.textContent = isReg ? '正在提交注册…' : '正在验证登录…';

  try {
    let pendingResult = null;
    if (isDesktop && cloudUrl) {
      const res = await apiJson('/api/sync/connect', {
        remoteUrl: cloudUrl,
        claimLocalData,
        mode: state.authMode,
        account: isReg ? undefined : account,
        username: isReg ? username : undefined,
        email: isReg ? (email || undefined) : undefined,
        displayName: isReg ? (displayName || username) : undefined,
        inviteCode: isReg ? (inviteCode || undefined) : undefined,
        registerNote: isReg ? (registerNote || undefined) : undefined,
        password,
        syncAiKeys: state.storagePrefs.syncAiKeys,
        autoSync: true
      });
      if (res.pendingApproval) {
        pendingResult = res;
      } else {
        if (!res.sync?.connected || !res.sync.user?.id || !res.sync.remoteUrl || !res.serverTime) {
          throw new Error('桌面同步未返回有效的账号绑定回执');
        }
        const syncedAt = res.serverTime;
        state.serverSyncState = res.sync;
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
        showToast('已登录并开启云端无感自动同步');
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
            claimLocalData: isDesktop ? claimLocalData : false
          }
        : { account, password, claimLocalData: isDesktop ? claimLocalData : false };
      const res = await apiJson(endpoint, body, 'POST', { token: '' });

      if (res.pendingApproval) {
        pendingResult = res;
      } else {
        const token = res.token || '';
        const user = res.user || null;
        if (!token || !user?.id) throw new Error('登录服务未返回有效会话');
        const accountServer = base || window.location.origin;
        state.localClient = createLocalDataClient(accountServer, user.id);
        state.storagePrefs = saveStoragePrefs({ token, user, accountServer, pendingSyncCount: 0, lastSyncedAt: '' });

        let syncNote = '';
        if (!isDesktop) {
          if (claimLocalData) {
            const guest = await createLocalDataClient().exportAllForSync({ syncAiKeys: state.storagePrefs.syncAiKeys });
            await state.localClient.applyRemoteSyncChanges(guest, { syncAiKeys: state.storagePrefs.syncAiKeys });
          }
          const synced = await syncWithAccountServer({
            localClient: state.localClient,
            serverUrl: base,
            token,
            syncAiKeys: state.storagePrefs.syncAiKeys
          });
          if (state.storagePrefs.token === token) state.storagePrefs.lastSyncedAt = synced.serverTime;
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
        await loadStrategyCenter();
      }
    }
  } catch (err) {
    const code = err.code || '';
    if (code === 'ACCOUNT_PENDING' || code === 'ACCOUNT_REJECTED' || code === 'ACCOUNT_DISABLED') {
      const toneCls = code === 'ACCOUNT_PENDING' ? 'is-warn-alert' : 'is-err';
      const badgeLabel = code === 'ACCOUNT_PENDING' ? '待审核' : code === 'ACCOUNT_REJECTED' ? '审核未通过' : '账号已禁用';
      msgEl.className = `ai-test-result auth-status-alert ${toneCls}`;
      msgEl.innerHTML = `<div class="auth-status-alert-head"><span class="admin-status-badge ${code === 'ACCOUNT_PENDING' ? 'is-pending' : code === 'ACCOUNT_REJECTED' ? 'is-rejected' : 'is-disabled'}">${badgeLabel}</span><strong>${escapeHtml(err.message)}</strong></div>`
        + (err.reviewNote ? `<div class="auth-status-alert-note">审核意见：${escapeHtml(err.reviewNote)}</div>` : '');
    } else {
      msgEl.className = 'ai-test-result is-err';
      msgEl.textContent = err.message;
    }
  } finally {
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
  const revokeOtherSessions = document.getElementById('profile-revoke-others').checked;
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');

  try {
    const res = await apiJson(
      `${base}/api/auth/profile`,
      {
        displayName: displayName || undefined,
        email,
        bio,
        currentPassword: currentPassword || undefined,
        newPassword: newPassword || undefined,
        revokeOtherSessions: Boolean(newPassword && revokeOtherSessions)
      },
      'PUT',
      { token: state.storagePrefs.token }
    );
    if (res.user) {
      state.storagePrefs = saveStoragePrefs({ user: res.user });
      if (state.serverSyncState?.connected) {
        state.serverSyncState = { ...state.serverSyncState, user: res.user };
      }
      refreshAccountStatus();
    }
    document.getElementById('profile-current-password').value = '';
    document.getElementById('profile-new-password').value = '';
    const extraNote = res.revokedOtherCount > 0 ? `，已自动下线 ${res.revokedOtherCount} 台其他设备` : '';
    showToast(`账号资料与安全设置已保存${extraNote}`);
    if (res.revokedOtherCount > 0) loadAccountSessions();
  } catch (err) {
    showToast(`保存资料失败：${err.message}`);
  }
}

/**
 * 导入并安全合并个人 JSON 备份数据（对接 `POST /api/account/import`，自动忽略明文密码/密钥）。
 * @param {File} file - 用户选择的 JSON 备份文件。
 * @returns {Promise<void>}
 */
export async function handleImportAccountData(file) {
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
    if (getActiveUser() && (state.backendAvailable || base) && state.connection.online) {
      const res = await apiJson(`${base}/api/account/import`, parsed, 'POST', { token: state.storagePrefs.token });
      const imp = res.imported || {};
      showToast(`导入合并成功：卦录 ${imp.readings ?? 0} 条 / 验卦 ${imp.verifications ?? 0} 条 / 解卦 ${imp.interpretations ?? 0} 条`);
      const meRes = await apiJson(`${base}/api/auth/me`, undefined, 'GET', { token: state.storagePrefs.token, skipAuthReset: true }).catch(() => null);
      if (meRes?.stats) {
        state.accountStats = meRes.stats;
        renderAccountOverviewPanel();
      }
      scheduleAutoSync('account-import');
    } else {
      const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.readings) ? parsed.readings : []);
      const res = await state.localClient.importReadings(items);
      showToast(`已导入至本机暂存：${res.imported ?? 0} 条`);
    }
    if (state.activeView === 'ledger') await loadLedgerReadings();
    else if (state.activeView === 'strategy') await loadStrategyCenter();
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
      minLength: 6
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
    else if (state.activeView === 'strategy') await loadStrategyCenter();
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
      minLength: 6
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
    state.aiConfigsLoaded = false;
    resetAdminRuntimeState();
    refreshAccountStatus();
    await loadAiConfigs();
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
  const quota = Number(data.quota ?? 0);
  const createdCount = Number(data.createdCount ?? 0);
  const remaining = Math.max(0, Number(data.remainingQuota ?? (quota - createdCount)));
  const autoApprove = Boolean(data.autoApprove);

  badgeEl.textContent = allowed ? `剩余配额 ${remaining} / ${quota}` : '未开放个人邀请';
  badgeEl.className = `rule-tag ${allowed && remaining > 0 ? 'tone-good' : 'tone-warn'}`;
  hintEl.textContent = allowed
    ? (autoApprove
      ? '通过您的专属邀请链接注册的新易友将免审核直通，注册后立即生效登录。'
      : '通过您的专属邀请链接注册的新易友将进入管理员审核队列。')
    : '当前全站策略未开启普通用户自主邀请权限，如需邀请码请联系系统管理员。';
  controlsEl.classList.toggle('is-hidden', !allowed);
  createBtn.disabled = !allowed || remaining <= 0;
  createBtn.textContent = remaining <= 0 ? '个人邀请配额已用满' : '一键生成专属邀请码';

  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) {
    listEl.innerHTML = '<div class="ai-empty-hint">尚未生成专属邀请码，点击上方按钮即可一键创建并分享。</div>';
  } else {
    listEl.innerHTML = items.map((inv) => {
      const eff = inv.effectiveStatus || inv.status || 'active';
      const stMeta = INVITE_STATUS_META[eff] || INVITE_STATUS_META.active;
      const maxStr = Number(inv.maxUses) === 0 ? '不限' : String(inv.maxUses ?? 1);
      const expStr = inv.expiresAt ? String(inv.expiresAt).slice(0, 16).replace('T', ' ') : '永久有效';
      return `<div class="my-invite-item" data-my-invite-id="${escapeHtml(inv.id)}" data-my-invite-code="${escapeHtml(inv.code)}">`
        + `<div class="my-invite-top">`
        + `<code class="invite-code-mono">${escapeHtml(inv.code)}</code>`
        + `<span class="admin-status-badge ${stMeta.cls}">${stMeta.label}</span>`
        + `<span class="cat-pill">已用 ${escapeHtml(inv.usedCount ?? 0)} / ${escapeHtml(maxStr)}</span>`
        + `</div>`
        + `<div class="my-invite-meta">有效期至：${escapeHtml(expStr)}${inv.note ? ` · ${escapeHtml(inv.note)}` : ''}</div>`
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
      const ipText = s.ip || '本地回环';
      return `<div class="session-device-card${s.isCurrent ? ' is-current' : ''}" data-session-id="${escapeHtml(s.id)}">`
        + `<div class="session-device-info">`
        + `<div class="session-device-title-row">`
        + `<span class="session-device-name">${escapeHtml(deviceText)}</span>`
        + (s.isCurrent ? '<span class="verify-status-pill is-accurate">当前会话</span>' : '<span class="cat-pill">其他设备</span>')
        + `</div>`
        + `<div class="session-device-meta">IP：${escapeHtml(ipText)} · 活跃：${escapeHtml(lastSeen)}</div>`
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

/**
 * 导出当前账号或本机全部数据（已登录优先调 `GET /api/account/export`，未登录或离线导出本机 IndexedDB 脱敏完整备份）。
 * @returns {Promise<void>}
 */
export async function handleExportAccountData() {
  const activeUser = getActiveUser();
  const base = state.backendAvailable ? '' : (state.cloudServerUrl || '');
  const dateTag = new Date().toISOString().slice(0, 10);

  try {
    let jsonText = '';
    let sourceLabel = '本机完整备份';

    if (activeUser && (state.backendAvailable || base) && state.connection.online) {
      const headers = { Accept: 'application/json' };
      if (state.storagePrefs.token && !state.serverSyncState?.connected && new URL(base || window.location.origin).origin === new URL(state.storagePrefs.accountServer || window.location.origin).origin) {
        headers.Authorization = `Bearer ${state.storagePrefs.token}`;
      }
      const res = await fetch(`${base}/api/account/export`, {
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
      if (res.ok) {
        jsonText = await res.text();
        sourceLabel = '云端账号全量备份';
      }
    }

    if (!jsonText) {
      const bundle = await state.localClient.exportAccountBundle();
      jsonText = JSON.stringify(bundle, null, 2);
      sourceLabel = '本机完整脱敏备份';
    }

    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `易道卷宗-个人数据备份-${dateTag}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showToast(`已导出${sourceLabel} JSON（密钥已脱敏）`);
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

  state.storagePrefs = saveStoragePrefs({ token: '', user: null, accountServer: '', lastSyncedAt: '', pendingSyncCount: 0 });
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

  const body = {
    mode: state.mode,
    method: extra.method || state.method,
    question: question || '综合运势与事态研判',
    category: state.category,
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
    + (cal.trueSolar.enabled ? `<span class="gz-meta-item">真太阳时：<strong>${escapeHtml(cal.trueSolar.formatted)}</strong>（${cal.trueSolar.longitude}°E）</span>` : '')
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
  const reasonLbl = REASONING_LABELS[ai.reasoningEffort || 'auto'] || '自动';
  state.lastReadingHeaderKey = `${chart.chartId}|${strat.version || 1}|${Boolean(ai.configured)}|${ai.model || ''}|${ctxShort}|${reasonLbl}`;

  document.getElementById('ai-reading-badges').innerHTML =
    `<span class="strategy-mini-badge">v${escapeHtml(strat.version || 1)} · ${escapeHtml(strat.name || '基线策略')}</span>`
    + (ai.configured
      ? `<span class="rule-tag tone-good">${escapeHtml(ai.model || ai.provider)}</span>`
        + `<span class="rule-tag tone-info">上下文 ${ctxShort}</span>`
        + `<span class="rule-tag tone-ochre">思考 ${reasonLbl}</span>`
      : `<span class="rule-tag tone-warn">外部 AI 未配置（点右上角配置模型，或先用本地策略推演）</span>`);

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
        allowLocalFallback
      })
    });

    const contentType = res.headers.get('content-type') || '';
    if (!res.ok) {
      const errJson = contentType.includes('application/json') ? await res.json() : {};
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
 * @returns {string} 验卦表单 HTML 字符串。
 */
export function buildVerifyFormHtml(chartId, verification, adminOwnerId = '') {
  const v = verification || {};
  const outcome = v.outcome || 'pending';
  const score = Number(v.accuracyScore) || 0;
  const timingMatch = v.timingMatch || 'na';
  const selectedTags = new Set(Array.isArray(v.feedbackTags) ? v.feedbackTags : []);
  const allTags = state.meta.feedbackTags.length ? state.meta.feedbackTags : DEFAULT_FEEDBACK_TAGS;

  const starsHtml = [1, 2, 3, 4, 5].map((n) => (
    `<button type="button" class="star-btn${n <= score ? ' is-filled' : ''}" data-star-val="${n}" aria-label="${n} 星">★</button>`
  )).join('');

  const tagsHtml = allTags.map((tag) => (
    `<button type="button" class="tag-toggle-chip${selectedTags.has(tag) ? ' is-selected' : ''}" data-feedback-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
  )).join('');

  const ownerAttr = adminOwnerId ? ` data-verify-owner="${escapeHtml(adminOwnerId)}"` : '';

  return `<div class="verify-form-box" data-verify-chart="${escapeHtml(chartId)}"${ownerAttr} data-star-score="${score}">`
    + `<div class="verify-row-top">`
    + `<div class="field-group" style="margin:0;">`
    + `<label class="field-label">应验结论</label>`
    + `<select class="select-input vf-outcome">`
    + Object.entries(OUTCOME_LABELS).map(([k, lbl]) => `<option value="${k}"${outcome === k ? ' selected' : ''}>${lbl}</option>`).join('')
    + `</select>`
    + `</div>`
    + `<div class="field-group" style="margin:0;">`
    + `<span class="field-label">准确度星级</span>`
    + `<div class="star-rating" role="group" aria-label="准确度 1 至 5 星">${starsHtml}</div>`
    + `</div>`
    + `<div class="field-group" style="margin:0;">`
    + `<label class="field-label">应期对照</label>`
    + `<select class="select-input vf-timing">`
    + Object.entries(TIMING_LABELS).map(([k, lbl]) => `<option value="${k}"${timingMatch === k ? ' selected' : ''}>${lbl}</option>`).join('')
    + `</select>`
    + `</div>`
    + `</div>`
    + `<div class="field-group" style="margin-bottom:8px;">`
    + `<span class="field-label">偏差与亮点标签（多选，用于 AI 策略定向校准）</span>`
    + `<div class="feedback-tag-grid">${tagsHtml}</div>`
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
  const badgeText = v?.accuracyScore
    ? `${OUTCOME_LABELS[outcome] || outcome} · ${v.accuracyScore}★`
    : (OUTCOME_LABELS[outcome] || '待验证');

  const badge = document.getElementById('quick-verify-badge');
  badge.className = `verify-status-pill is-${outcome}`;
  badge.textContent = badgeText;

  const tabPill = document.getElementById('wb-verify-tab-pill');
  tabPill.className = `subtab-badge is-${outcome}`;
  tabPill.textContent = outcome === 'pending' ? '待验' : (v?.accuracyScore ? `${v.accuracyScore}★` : OUTCOME_LABELS[outcome]);

  document.getElementById('quick-verify-body').innerHTML = buildVerifyFormHtml(state.currentChart.chartId, v);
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
  const accuracyScore = Number(formBox.dataset.starScore) || null;
  const timingMatch = formBox.querySelector('.vf-timing').value;
  const feedbackTags = [...formBox.querySelectorAll('.tag-toggle-chip.is-selected')].map((el) => el.dataset.feedbackTag);
  const actualEvent = formBox.querySelector('.vf-actual').value.trim();
  const userNotes = formBox.querySelector('.vf-notes').value.trim();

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
      await Promise.all([loadAdminOverviewOnly(), loadAdminReadings(), loadAdminUsers()]);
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
      `<tr class="najia-row${ln.isMoving ? ' is-moving-row' : ''}" data-line-pos="${ln.position}">`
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
  if (ly.patterns.isDuFa) globalBadges.push(`<span class="cat-pill">独发：第${ly.patterns.duFaPosition}爻</span>`);
  if (ly.patterns.isDuJing) globalBadges.push(`<span class="cat-pill">独静：第${ly.patterns.duJingPosition}爻</span>`);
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
    const posAttr = posList.length ? ` data-lines="${posList.join(',')}"` : '';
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
    `<div class="ys-card"${g.pos.length ? ` data-lines="${g.pos.join(',')}"` : ''}>`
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
    + `<div class="box-hint">先天数 ${tri.xiantianNumber} · 后天方位 ${escapeHtml(tri.directionHoutian)} · 卦气：${escapeHtml(strengthText)}</div>`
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
      return `<li class="evidence-item"${posList.length ? ` data-lines="${posList.join(',')}"` : ''}>`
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
    + `<div class="timing-box"><h4>先天数应期参考（本卦数和 ${yq.baseXiantianSum} · 含动爻全和 ${yq.fullXiantianSum}）</h4>`
    + `<p style="margin:0 0 6px;">${escapeHtml(yq.elementTiming)}</p>`
    + `<ul class="timing-list">`
    + paces.map((p) => `<li><strong>${escapeHtml(p.label)} → ${p.value}</strong>：${escapeHtml(p.note)}</li>`).join('')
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
    const posAttr = item.position ? ` data-lines="${item.position}"` : '';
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
    + `<h3 class="zhuxi-rule-title">动爻数：${zy.movingCount} 爻 · ${escapeHtml(zy.ruleName)}</h3>`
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
      return `<li class="evidence-item"${posList.length ? ` data-lines="${posList.join(',')}"` : ''}>`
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
    return `<div class="scripture-line-item${isMov ? ' is-moving-line' : ''}" data-lines="${ln.position}">`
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
    const scoreText = item.verification?.accuracyScore ? ` · ${item.verification.accuracyScore}★` : '';
    const aiCount = Number(item.aiCount || item.interpretationCount || 0);
    const stratVer = item.strategyVersion || item.strategyVersionId || 1;
    const createdText = item.createdAt ? String(item.createdAt).slice(0, 16).replace('T', ' ') : '';
    const isSelected = state.selectedLedgerId === item.chartId;

    return `<button type="button" class="ledger-row${isSelected ? ' is-selected' : ''}" role="option" aria-selected="${isSelected}" data-ledger-id="${escapeHtml(item.chartId)}">`
      + `<div class="ledger-row-top">`
      + `<span class="ledger-row-hex">${escapeHtml(hexDesc)}</span>`
      + `<span class="verify-status-pill is-${escapeHtml(outcome)}">${escapeHtml(OUTCOME_LABELS[outcome] || outcome)}${escapeHtml(scoreText)}</span>`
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
    + buildVerifyFormHtml(item.chartId, item.verification);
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

/* ==========================================================================
   视图五：策略演进中心（指标带 + 三大聚焦子页签）
   ========================================================================== */

/**
 * 并发拉取策略演进中心全部数据并刷新指标带与四大子页签（兼容后端 SQLite 与纯浏览器 IndexedDB）。
 * @returns {Promise<void>}
 */
export async function loadStrategyCenter() {
  try {
    if (isBrowserStorageMode()) {
      const [analyticsRes, activeStrat, versionsRes, optRes] = await Promise.all([
        state.localClient.getAnalytics(),
        state.localClient.getActiveStrategy(),
        state.localClient.listStrategies(),
        state.localClient.listOptimizations()
      ]);
      await loadAiConfigs();
      state.analytics = analyticsRes;
      state.activeStrategy = activeStrat;
      state.strategyVersions = versionsRes;
      state.optimizationRuns = optRes;
    } else {
      const [configsRes, analyticsRes, currentRes, versionsRes, optRes] = await Promise.all([
        apiJson('/api/ai/configs'),
        apiJson('/api/analytics'),
        apiJson('/api/strategy/current'),
        apiJson('/api/strategy/versions'),
        apiJson('/api/strategy/optimizations')
      ]);

      state.aiConfigs = Array.isArray(configsRes.items) ? configsRes.items : [];
      state.aiConfigsLoaded = true;
      state.analytics = analyticsRes;
      state.activeStrategy = currentRes.strategy || currentRes;
      if (Array.isArray(currentRes.immutableLaws)) state.meta.immutableLaws = currentRes.immutableLaws;
      state.strategyVersions = Array.isArray(versionsRes.items) ? versionsRes.items : [];
      state.optimizationRuns = Array.isArray(optRes.items) ? optRes.items : [];
      if (configsRes.aiStatus) state.aiStatus = configsRes.aiStatus;
    }

    renderAiConfigLists();
    renderAnalyticsSection();
    renderStrategyControlSection();
    refreshHeaderStatus();
    if (state.strategyTab === 'skill') {
      await loadSkillHarnesses();
    }
  } catch (err) {
    showToast(`加载策略演进中心失败：${err.message}`);
  }
}

/**
 * 渲染策略演进顶部 KPI 指标带及验卦数据洞察拆解卡片。
 * @returns {void}
 */
export function renderAnalyticsSection() {
  const a = state.analytics || {};
  const totalReadings = a.totalReadings ?? 0;
  const verifiedCount = a.verifiedCount ?? 0;
  const accRate = a.accuracyRate != null ? `${Math.round(a.accuracyRate * 100)}%` : '—';
  const avgScore = a.averageScore != null ? `均分 ${Number(a.averageScore).toFixed(1)}★` : '尚无星级评分';
  const curVer = state.activeStrategy ? `v${state.activeStrategy.version}` : 'v1';
  const curName = state.activeStrategy?.name || '正统基线策略';

  document.getElementById('analytics-kpi-grid').innerHTML =
    `<div class="kpi-card"><div class="kpi-label">累计存录卦例</div><div class="kpi-value">${escapeHtml(totalReadings)}</div><div class="kpi-sub">${escapeHtml(getStorageLabel())}</div></div>`
    + `<div class="kpi-card"><div class="kpi-label">已验卦复盘样本</div><div class="kpi-value">${escapeHtml(verifiedCount)}</div><div class="kpi-sub">待验 ${Math.max(0, totalReadings - verifiedCount)} 条</div></div>`
    + `<div class="kpi-card is-accent"><div class="kpi-label">综合验卦准确率</div><div class="kpi-value">${escapeHtml(accRate)}</div><div class="kpi-sub">${escapeHtml(avgScore)}</div></div>`
    + `<div class="kpi-card"><div class="kpi-label">当前激活策略</div><div class="kpi-value">${escapeHtml(curVer)}</div><div class="kpi-sub">${escapeHtml(curName)}</div></div>`;

  const renderBars = (items, toneFn) => {
    if (!items || !items.length) return '<p class="box-hint" style="margin:0;">暂无已验卦统计样本，请先在「卦簿与验卦」回填真实应验记录。</p>';
    return `<div class="metric-bar-list">`
      + items.map((it) => {
        const pct = Math.max(0, Math.min(100, Math.round((it.rate ?? 0) * 100)));
        const tone = toneFn ? toneFn(it, pct) : (pct >= 70 ? 'is-jade' : pct >= 45 ? 'is-ochre' : 'is-cinnabar');
        return `<div class="metric-bar-row">`
          + `<span class="metric-bar-name" title="${escapeHtml(it.label)}">${escapeHtml(it.label)}</span>`
          + `<div class="metric-bar-track"><div class="metric-bar-fill ${tone}" style="width:${pct}%"></div></div>`
          + `<span class="metric-bar-val">${pct}% (${it.count})</span>`
          + `</div>`;
      }).join('')
      + `</div>`;
  };

  const modeList = Array.isArray(a.byMode)
    ? a.byMode
    : Object.entries(a.byMode || {}).map(([mode, stat]) => ({ mode, ...stat }));
  const modeRows = modeList
    .filter((stat) => (stat.verified ?? stat.total ?? 0) > 0)
    .map((stat) => ({
      label: SCHOOL_CONFIG[stat.mode]?.shortName || stat.mode,
      rate: stat.accuracyRate ?? stat.rate ?? 0,
      count: stat.verified ?? stat.total ?? 0
    }));

  const catNameMap = new Map(state.meta.categories.map((c) => [c.id, c.name]));
  const catList = Array.isArray(a.byCategory)
    ? a.byCategory
    : Object.entries(a.byCategory || {}).map(([categoryId, stat]) => ({ categoryId, ...stat }));
  const catRows = catList
    .filter((stat) => (stat.verified ?? stat.total ?? 0) > 0)
    .map((stat) => ({
      label: stat.categoryName || stat.name || catNameMap.get(stat.categoryId) || stat.categoryId,
      rate: stat.accuracyRate ?? stat.rate ?? 0,
      count: stat.verified ?? stat.total ?? 0
    }));

  const timingDist = a.timingDistribution || {};
  const timingTotal = ['exact', 'early', 'late', 'missed'].reduce((s, k) => s + Number(timingDist[k] || 0), 0);
  const timingRows = ['exact', 'early', 'late', 'missed']
    .filter((k) => Number(timingDist[k] || 0) > 0)
    .map((k) => ({
      key: k,
      label: `应期${TIMING_LABELS[k]}`,
      rate: timingTotal ? Number(timingDist[k]) / timingTotal : 0,
      count: Number(timingDist[k])
    }));

  const tagEntries = Array.isArray(a.feedbackTagCounts)
    ? a.feedbackTagCounts
    : Object.entries(a.tagCountMap || {}).map(([tag, count]) => ({ tag, count })).sort((x, y) => y.count - x.count);

  const tagCloudHtml = tagEntries.length
    ? `<div class="tag-cloud">${tagEntries.map((t) => {
      const cls = POSITIVE_FEEDBACK_TAGS.has(t.tag) ? 'is-good' : 'is-issue';
      return `<span class="tag-cloud-item ${cls}"><span>${escapeHtml(t.tag)}</span><span class="tag-cloud-count">×${escapeHtml(t.count)}</span></span>`;
    }).join('')}</div>`
    : '<p class="box-hint" style="margin:0;">尚未标记用户反馈标签。</p>';

  const byVersion = Array.isArray(a.byStrategyVersion)
    ? a.byStrategyVersion
    : Object.entries(a.byStrategyVersion || {}).map(([version, stat]) => ({ version, ...stat }));

  const versionTableHtml = byVersion.length
    ? `<div class="strategy-compare-table-wrap"><table class="strategy-compare-table">`
      + `<thead><tr><th>策略版本</th><th>总卦数</th><th>已验数</th><th>综合准确率</th><th>平均星级</th></tr></thead>`
      + `<tbody>${byVersion.map((row) => (
        `<tr>`
        + `<td><strong>v${escapeHtml(row.version ?? row.strategyVersionId ?? 1)}</strong> ${row.name ? escapeHtml(row.name) : ''}</td>`
        + `<td>${escapeHtml(row.total ?? row.totalReadings ?? 0)}</td>`
        + `<td>${escapeHtml(row.verified ?? row.verifiedCount ?? 0)}</td>`
        + `<td>${row.accuracyRate != null ? `${Math.round(row.accuracyRate * 100)}%` : '—'}</td>`
        + `<td>${row.averageScore != null ? `${Number(row.averageScore).toFixed(1)}★` : '—'}</td>`
        + `</tr>`
      )).join('')}</tbody></table></div>`
    : '<p class="box-hint" style="margin:0;">暂无多版本对照样本。</p>';

  document.getElementById('analytics-breakdown-grid').innerHTML =
    `<div class="insight-card"><h4 class="sub-block-title">各流派验卦准确率</h4>${renderBars(modeRows)}</div>`
    + `<div class="insight-card"><h4 class="sub-block-title">各占问分类准确率</h4>${renderBars(catRows)}</div>`
    + `<div class="insight-card"><h4 class="sub-block-title">应期对照分布</h4>${renderBars(timingRows, (it) => (it.key === 'exact' ? 'is-jade' : it.key === 'missed' ? 'is-cinnabar' : 'is-ochre'))}</div>`
    + `<div class="insight-card"><h4 class="sub-block-title">高频用户反馈标签云</h4>${tagCloudHtml}</div>`
    + `<div class="insight-card is-full-span"><h4 class="sub-block-title">策略版本演进前后效果对比</h4>${versionTableHtml}</div>`;
}

/**
 * 渲染当前策略参数、古法铁律锁定区、AI 诊断提案 Diff 列表与版本演进时间线。
 * @returns {void}
 */
export function renderStrategyControlSection() {
  const strat = state.activeStrategy;
  const cfg = strat?.config || {};
  const cast = cfg.castingStrategy || {};
  const ly = cfg.liuyaoWeights || {};
  const mh = cfg.meihuaWeights || {};
  const zy = cfg.zhouyiStrategy || {};
  const aiStyle = cfg.aiReadingStyle || {};
  const guidelines = Array.isArray(aiStyle.customGuidelines) ? aiStyle.customGuidelines : [];
  const catPref = cast.categoryPreferredMode || {};
  const catNameMap = new Map(state.meta.categories.map((c) => [c.id, c.name]));

  const formatVal = (val) => {
    if (val === null || val === undefined) return '无';
    if (typeof val === 'boolean') return val ? '开启' : '关闭';
    if (typeof val === 'string') return ENUM_LABELS[val] || val;
    if (Array.isArray(val)) {
      if (!val.length) return '空';
      return val.map((item) => (typeof item === 'object' && item.rule ? `[${item.scope}] ${item.rule}` : String(item))).join('；');
    }
    return JSON.stringify(val);
  };

  const catPrefText = Object.keys(catPref).length
    ? Object.entries(catPref).map(([k, m]) => `${catNameMap.get(k) || k}→${ENUM_LABELS[m] || m}`).join('、')
    : '沿用用户自选';

  document.getElementById('current-strategy-panel').innerHTML =
    `<div class="version-head">`
    + `<div>`
    + `<span class="school-pill">当前生效 · v${escapeHtml(strat?.version || 1)}</span>`
    + `<strong style="margin-left:8px;font-family:var(--font-serif);font-size:1rem;">${escapeHtml(strat?.name || '正统基线策略 v1')}</strong>`
    + `</div>`
    + `<span class="box-hint">${escapeHtml(strat?.createdBy || 'system')}</span>`
    + `</div>`
    + (strat?.changeSummary ? `<p class="box-hint" style="margin:4px 0 8px;">变更摘要：${escapeHtml(strat.changeSummary)}</p>` : '')
    + `<div class="param-group-grid">`
    + `<div class="param-group-box"><h4>起卦策略倾向</h4><ul class="param-kv-list">`
    + `<li><span>默认流派</span><span class="param-kv-val">${escapeHtml(formatVal(cast.defaultMode || 'liuyao'))}</span></li>`
    + `<li><span>子时换日</span><span class="param-kv-val">${escapeHtml(formatVal(cast.defaultDayBoundary || 'zi_23'))}</span></li>`
    + `<li><span>真太阳时默认</span><span class="param-kv-val">${escapeHtml(formatVal(Boolean(cast.defaultUseTrueSolarTime)))}</span></li>`
    + `<li><span>占类流派推荐</span><span class="param-kv-val">${escapeHtml(catPrefText)}</span></li>`
    + `</ul></div>`
    + `<div class="param-group-box"><h4>六爻解卦权重与口径</h4><ul class="param-kv-list">`
    + `<li><span>月建 / 日辰 / 动爻</span><span class="param-kv-val">${escapeHtml(`${ly.monthWeight ?? 1} / ${ly.dayWeight ?? 1} / ${ly.movingLineWeight ?? 1.2}`)}</span></li>`
    + `<li><span>旬空 / 月破 / 暗动</span><span class="param-kv-val">${escapeHtml(`${ly.xunkongPenalty ?? 1} / ${ly.yuepoPenalty ?? 1} / ${ly.andongBonus ?? 1}`)}</span></li>`
    + `<li><span>世应权重 / 神煞展开</span><span class="param-kv-val">${escapeHtml(`${ly.shiYingWeight ?? 1} / ${formatVal(Boolean(ly.includeShenshaInPrompt))}`)}</span></li>`
    + `<li><span>应期偏向 / 古籍优先</span><span class="param-kv-val">${escapeHtml(`${formatVal(ly.yingqiBias || 'balanced')} · ${formatVal(ly.strictClassicPriority || 'zengshan')}`)}</span></li>`
    + `</ul></div>`
    + `<div class="param-group-box"><h4>梅花与周易策略</h4><ul class="param-kv-list">`
    + `<li><span>梅花 结局/互卦/卦气</span><span class="param-kv-val">${escapeHtml(`${mh.outcomeWeight ?? 1.6} / ${mh.processWeight ?? 1} / ${mh.seasonalQiWeight ?? 1.2}`)}</span></li>`
    + `<li><span>外应互参 / 错综旁通</span><span class="param-kv-val">${escapeHtml(`${formatVal(mh.useExternalOmen !== false)} / ${formatVal(mh.includeCuoZong !== false)}`)}</span></li>`
    + `<li><span>古筮 象传 / 高岛语境</span><span class="param-kv-val">${escapeHtml(`${formatVal(zy.emphasizeXiangzhuan !== false)} / ${formatVal(zy.gaodaoModernContext !== false)}`)}</span></li>`
    + `</ul></div>`
    + `<div class="param-group-box"><h4>AI 解卦风格配置</h4><ul class="param-kv-list">`
    + `<li><span>断语直白度</span><span class="param-kv-val">${escapeHtml(formatVal(aiStyle.directness || 'balanced'))}</span></li>`
    + `<li><span>古籍引证深度</span><span class="param-kv-val">${escapeHtml(formatVal(aiStyle.classicalCitationDepth || 'standard'))}</span></li>`
    + `<li><span>重点强调模块</span><span class="param-kv-val">${escapeHtml(aiStyle.structureEmphasis?.length ? aiStyle.structureEmphasis.join('、') : '标准全项')}</span></li>`
    + `</ul></div>`
    + `</div>`
    + `<div style="margin-top:11px;"><div class="field-label">已习得本地经验准则（${guidelines.length} 条）</div>`
    + (guidelines.length
      ? `<ul class="guideline-list">${guidelines.map((g) => (
        `<li class="guideline-item">`
        + `<span class="cat-pill" style="margin-right:6px;">${escapeHtml(ENUM_LABELS[g.scope] || g.scope || '通用')}</span>`
        + `<span>${escapeHtml(g.rule)}</span>`
        + (Array.isArray(g.evidenceChartIds) && g.evidenceChartIds.length
          ? `<div class="evidence-id-list" style="margin-top:4px;"><span class="box-hint">依据卦例：</span>${g.evidenceChartIds.map((cid) => `<button type="button" class="link-btn btn-open-evidence" data-evidence-id="${escapeHtml(cid)}">${escapeHtml(cid)}</button>`).join('')}</div>`
          : '')
        + `</li>`
      )).join('')}</ul>`
      : '<p class="box-hint" style="margin:0;">当前为原生基线，提交验卦反馈并运行优化后将自动沉淀经验准则。</p>')
    + `</div>`;

  const laws = state.meta.immutableLaws || [];
  document.getElementById('immutable-laws-box').innerHTML =
    `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">`
    + `<h3 class="sub-block-title" style="margin:0;color:var(--cinnabar);">不可篡改古法铁律锁定区</h3>`
    + `<span class="mini-seal">古法<br>锁定</span>`
    + `</div>`
    + `<p class="box-hint" style="margin:6px 0 0;">以下易学根基受代码层安全护栏硬性锁死，AI 策略优化器绝不触碰古法红线：</p>`
    + `<ol class="immutable-laws-list">${laws.map((law) => `<li>${escapeHtml(law)}</li>`).join('')}</ol>`;

  const deliveryHint = document.getElementById('strategy-delivery-hint');
  deliveryHint.textContent = getActiveUser()
    ? '这里是个人提案。管理员下发不会新增个人提案，请到「策略版本」查看当前生效版本。'
    : '当前显示本机数据。要查看管理员下发的策略，请先登录目标账号，再查看「策略版本」。';
  const runsEl = document.getElementById('optimization-runs-list');
  if (!state.optimizationRuns.length) {
    runsEl.innerHTML = state.analytics?.verifiedCount > 0
      ? '<div class="ai-empty-hint">已有验卦反馈。点击「生成 AI 诊断优化提案」，可先查看建议，不会自动应用。</div>'
      : '<div class="ai-empty-hint">还没有可用于优化的验卦反馈。<button type="button" class="link-btn btn-open-feedback-ledger">去卦簿填写反馈</button></div>';
  } else {
    runsEl.innerHTML = state.optimizationRuns.map((run) => {
      const statusText = run.status === 'applied' ? (run.appliedStrategyId === strat?.id ? '当前生效' : '已采纳 · 历史版本') : run.status === 'rejected' ? '已驳回' : '待审阅提案';
      const statusCls = run.status === 'applied' ? 'is-accurate' : run.status === 'rejected' ? 'is-inaccurate' : 'is-partial';
      const diffs = Array.isArray(run.diff) ? run.diff : [];
      const evidenceIds = Array.isArray(run.evidenceChartIds) ? run.evidenceChartIds : [];
      const warnings = Array.isArray(run.warnings) ? run.warnings : (Array.isArray(run.metrics?.warnings) ? run.metrics.warnings : []);
      const modeLabel = run.analyzerMode === 'ai' ? 'AI 智能诊断' : '本地统计优化器';

      const diffTableHtml = diffs.length
        ? `<div class="opt-diff-table-wrap"><table class="opt-diff-table">`
          + `<thead><tr><th>策略参数项</th><th>原值 → 建议值</th></tr></thead>`
          + `<tbody>${diffs.map((d) => (
            `<tr>`
            + `<td><strong>${escapeHtml(d.label || d.path)}</strong><div class="box-hint mono-input" style="font-size:0.72rem;">${escapeHtml(d.path)}</div></td>`
            + `<td><span class="diff-before">${escapeHtml(formatVal(d.before))}</span><span class="diff-arrow">→</span><span class="diff-after">${escapeHtml(formatVal(d.after))}</span></td>`
            + `</tr>`
          )).join('')}</tbody></table></div>`
        : '<p class="box-hint">本次诊断未产生数值参数变更（当前策略已处于合理区间）。</p>';

      return `<article class="opt-run-card is-${escapeHtml(run.status || 'proposed')}" data-run-id="${escapeHtml(run.id)}">`
        + `<div class="opt-run-head">`
        + `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;">`
        + `<strong>优化提案 #${escapeHtml(run.id)}</strong>`
        + `<span class="verify-status-pill ${statusCls}">${statusText}</span>`
        + `<span class="cat-pill">${escapeHtml(modeLabel)}</span>`
        + `<span class="box-hint">分析样本：${escapeHtml(run.sampleCount ?? 0)} 例</span>`
        + `</div>`
        + `<span class="box-hint">${escapeHtml(String(run.createdAt || '').slice(0, 19).replace('T', ' '))}</span>`
        + `</div>`
        + (run.diagnosisMarkdown ? `<div class="md-body" style="margin-bottom:9px;">${renderSafeMarkdown(run.diagnosisMarkdown)}</div>` : '')
        + (run.rationale ? `<p class="box-hint" style="margin:0 0 8px;">核心依据：${escapeHtml(run.rationale)}</p>` : '')
        + diffTableHtml
        + (warnings.length ? `<div class="opt-warnings-box"><strong>安全护栏裁剪提醒：</strong>${warnings.map(escapeHtml).join('；')}</div>` : '')
        + `<div class="opt-actions-row">`
        + `<div class="evidence-id-list">`
        + `<span class="box-hint">引用验卦：</span>`
        + (evidenceIds.length
          ? evidenceIds.map((cid) => `<button type="button" class="link-btn btn-open-evidence" data-evidence-id="${escapeHtml(cid)}">${escapeHtml(cid)}</button>`).join('')
          : '<span class="box-hint">无</span>')
        + `</div>`
        + (run.status === 'proposed'
          ? `<div style="display:flex;gap:8px;">`
            + `<button type="button" class="btn-primary-sm btn-apply-proposal">采纳生效</button>`
            + `<button type="button" class="btn-ghost btn-reject-proposal">驳回提案</button>`
            + `</div>`
          : run.status === 'applied'
            ? '<button type="button" class="btn-outline btn-review-versions">查看策略版本与回退</button>'
            : '')
        + `</div>`
        + `</article>`;
    }).join('');
  }

  document.getElementById('strategy-versions-list').innerHTML = state.strategyVersions.map((ver) => {
    const evIds = Array.isArray(ver.evidenceChartIds) ? ver.evidenceChartIds : [];
    return `<div class="version-timeline-item${ver.isActive ? ' is-active-version' : ''}" data-version-id="${escapeHtml(ver.id)}">`
      + `<div class="version-head">`
      + `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;">`
      + `<span class="strategy-mini-badge">v${escapeHtml(ver.version)}</span>`
      + `<strong>${escapeHtml(ver.name)}</strong>`
      + (ver.isActive ? '<span class="verify-status-pill is-accurate">当前生效</span>' : '')
      + `<span class="box-hint">创建者：${escapeHtml(ver.createdBy || 'system')}</span>`
      + `</div>`
      + `<div style="display:flex;align-items:center;gap:10px;">`
      + `<span class="box-hint">${escapeHtml(String(ver.createdAt || '').slice(0, 19).replace('T', ' '))}</span>`
      + (!ver.isActive ? `<button type="button" class="btn-outline btn-xs btn-rollback-version">一键回滚激活</button>` : '')
      + `</div>`
      + `</div>`
      + (ver.changeSummary ? `<div style="font-size:0.83rem;margin-bottom:3px;">${escapeHtml(ver.changeSummary)}</div>` : '')
      + (ver.rationale ? `<div class="box-hint">${escapeHtml(ver.rationale)}${evIds.length ? `（依据 ${evIds.length} 例验卦）` : ''}</div>` : '')
      + `</div>`;
  }).join('');
}

/**
 * 触发后端 POST /api/strategy/optimize 生成 AI/统计诊断与优化提案，支持先审阅或一键应用。
 * @param {boolean} apply - true 表示诊断后立即创建新版本并生效，false 表示生成提案待审阅。
 * @returns {Promise<void>}
 */
export async function runStrategyOptimize(apply) {
  const statusEl = document.getElementById('opt-status-msg');
  const btnPropose = document.getElementById('btn-opt-propose');
  const btnApply = document.getElementById('btn-opt-apply');
  const focusNote = document.getElementById('opt-focus-note').value.trim();
  const preferAi = document.getElementById('opt-prefer-ai').checked;

  btnPropose.disabled = true;
  btnApply.disabled = true;
  statusEl.classList.remove('is-hidden');
  statusEl.textContent = apply ? '正在分析本地验卦样本并生成/应用新策略版本…' : '正在分析本地验卦样本并生成优化诊断提案…';

  try {
    const res = isBrowserStorageMode()
      ? await state.localClient.runLocalOptimization({ apply, focusNote })
      : await apiJson('/api/strategy/optimize', {
          triggerType: 'manual',
          apply,
          preferAi,
          focusNote: focusNote || undefined
        });

    if (res.needsFeedback || res.skipped || res.needsMoreData || res.ok === false) {
      statusEl.textContent = res.message || '请先在「卦簿与验卦」完成至少 1 条验卦反馈后再运行策略优化。';
      showToast(statusEl.textContent);
      return;
    }

    const diffLen = Array.isArray(res.run?.diff) ? res.run.diff.length : 0;
    if (apply && res.appliedStrategy) {
      statusEl.textContent = `已生成并激活新策略 v${res.appliedStrategy.version}（${res.appliedStrategy.name}），共调整 ${diffLen} 项参数。`;
      showToast(`策略已演进至 v${res.appliedStrategy.version}`);
    } else {
      statusEl.textContent = `优化提案 #${res.run?.id ?? ''} 已生成（${diffLen} 项参数建议变更），请在下方审阅 Diff 后决定采纳或驳回。`;
      showToast('已生成策略优化提案，请审阅');
    }
    await loadStrategyCenter();
    scheduleAutoSync('strategy-optimize');
  } catch (err) {
    statusEl.textContent = `策略优化提示：${err.message}`;
    showToast(`策略优化失败：${err.message}`);
  } finally {
    btnPropose.disabled = false;
    btnApply.disabled = false;
  }
}

/**
 * 响应 AI 配置档案卡片的操作按钮（激活、编辑、连通测试、删除），统一复用于侧滑抽屉与策略页档案列表。
 * @param {Event} evt - 点击事件对象。
 * @returns {Promise<void>}
 */
export async function handleAiConfigCardAction(evt) {
  const card = evt.target.closest('[data-cfg-id]');
  if (!card) return;
  const cfgId = Number(card.dataset.cfgId);
  const cfg = state.aiConfigs.find((c) => Number(c.id) === cfgId);
  if (!cfg) return;

  if (evt.target.closest('.btn-cfg-edit')) {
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
        res = await apiJson('/api/ai/test', { configId: cfgId, id: cfgId });
      }
      showToast(res.ok
        ? `「${cfg.name}」连通成功（${res.latencyMs ?? 0} ms）`
        : `「${cfg.name}」连通失败：${res.error || '请检查地址与密钥'}`);
    } catch (err) {
      showToast(`测试失败：${err.message}`);
    }
  } else if (evt.target.closest('.btn-cfg-activate')) {
    try {
      if (isBrowserStorageMode()) await state.localClient.activateAiConfig(cfgId);
      else await apiJson(`/api/ai/configs/${cfgId}/activate`, {});
      showToast(`已激活 AI 服务「${cfg.name}」`);
      await loadAiConfigs();
      scheduleAutoSync('ai-config-activate');
    } catch (err) {
      showToast(`激活失败：${err.message}`);
    }
  } else if (evt.target.closest('.btn-cfg-delete')) {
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

/* ==========================================================================
   视图六：Web 管理后台（多用户治理 / 数据稽核 / 选定样本定向决策更新）
   ========================================================================== */

/**
 * 清空管理后台内存缓存与勾选态（登出或切换非管理员账号时调用）。
 * @returns {void}
 */
export function resetAdminRuntimeState() {
  state.admin.overview = null;
  state.admin.settings = null;
  state.admin.users = [];
  state.admin.reviews = [];
  state.admin.reviewsPendingCount = 0;
  state.admin.invites = [];
  state.admin.invitesActiveCount = 0;
  state.admin.invitesTotal = 0;
  state.admin.recentlyCreatedInvites = [];
  state.admin.readings = [];
  state.admin.readingsTotal = 0;
  state.admin.optimizations = [];
  state.admin.auditLogs = [];
  state.admin.auditTotal = 0;
  state.admin.selectedUserIds = [];
  state.admin.selectedReviewIds = [];
  state.admin.selectedChartIds = [];
  state.admin.selectedChartMeta = {};
  state.admin.expandedDetailUserId = null;
  state.admin.userDetailCache = {};
  state.admin.expandedVerifyChartKey = null;
}

/**
 * 切换管理后台六大功能子页签（用户管理 / 用户审核 / 邀请码管理 / 用户数据稽核 / 选定样本决策更新 / 安全审计日志）。
 * @param {'users'|'reviews'|'invites'|'data'|'decision'|'audit'} tabId - 目标管理子页签标识。
 * @param {boolean} [autoLoad=true] - 切换后是否自动刷新该子页签数据。
 * @returns {void}
 */
export function switchAdminTab(tabId, autoLoad = true) {
  const nextTab = ['users', 'reviews', 'invites', 'data', 'decision', 'audit'].includes(tabId) ? tabId : 'users';
  state.admin.tab = nextTab;
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    const active = btn.dataset.adminTab === nextTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.admin-tab-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.id === `admin-panel-${nextTab}`);
  });

  if (nextTab === 'decision') {
    renderAdminCohortSummary();
  }
  if (!autoLoad || !isCurrentUserAdmin()) return;
  if (nextTab === 'users') loadAdminUsers();
  else if (nextTab === 'reviews') Promise.all([loadAdminSettings(), loadAdminReviews()]);
  else if (nextTab === 'invites') loadAdminInvites();
  else if (nextTab === 'data') loadAdminReadings();
  else if (nextTab === 'decision') loadAdminOptimizations();
  else if (nextTab === 'audit') loadAdminAuditLogs();
}

/**
 * 设置管理员定向决策更新的下发目标范围（全局默认 / 所选用户 / 全站用户）。
 * @param {'global_default'|'selected_users'|'all_users'} scope - 下发目标范围枚举。
 * @returns {void}
 */
export function setAdminTargetScope(scope) {
  const nextScope = ADMIN_SCOPE_META[scope] ? scope : 'global_default';
  state.admin.targetScope = nextScope;
  document.querySelectorAll('[data-admin-target-scope]').forEach((btn) => {
    const active = btn.dataset.adminTargetScope === nextScope;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  document.getElementById('admin-target-scope-desc').textContent = ADMIN_SCOPE_META[nextScope].desc;
}

/**
 * 仅拉取管理后台顶部 4 格总览 KPI 指标数据并刷新视图与角标。
 * @returns {Promise<void>}
 */
export async function loadAdminOverviewOnly() {
  if (!isCurrentUserAdmin()) return;
  const overview = await apiJson('/api/admin/overview');
  state.admin.overview = overview;
  if (overview.settings) {
    state.admin.settings = overview.settings;
    renderAdminSettings();
  }
  renderAdminOverview();
}

/**
 * 并发拉取管理后台全部核心数据（总览 KPI、用户、审核与注册策略、邀请码、数据稽核、定向决策、安全审计日志）。
 * @returns {Promise<void>}
 */
export async function loadAdminDashboard() {
  if (!isCurrentUserAdmin()) return;
  try {
    await Promise.all([
      loadAdminOverviewOnly(),
      loadAdminUsers(),
      loadAdminSettings(),
      loadAdminReviews(),
      loadAdminInvites(),
      loadAdminReadings(),
      loadAdminOptimizations(),
      loadAdminAuditLogs()
    ]);
    renderAdminCohortSummary();
  } catch (err) {
    showToast(`加载管理后台失败：${err.message}`);
  }
}

/**
 * 拉取全站注册与邀请策略设置（对接 `GET /api/admin/settings`）并同步控件状态。
 * @returns {Promise<void>}
 */
export async function loadAdminSettings() {
  if (!isCurrentUserAdmin()) return;
  try {
    const res = await apiJson('/api/admin/settings');
    state.admin.settings = res.settings || res.policy || res;
    renderAdminSettings();
  } catch (err) {
    showToast(`读取注册策略失败：${err.message}`);
  }
}

/**
 * 将 `state.admin.settings` 同步渲染到「用户审核 → 全站注册与邀请策略设置」Bento 卡片。
 * @returns {void}
 */
export function renderAdminSettings() {
  const s = state.admin.settings;
  if (!s) return;
  const mode = REGISTRATION_POLICY_META[s.registrationMode] ? s.registrationMode : 'open';
  document.querySelectorAll('[data-admin-policy-mode]').forEach((btn) => {
    const active = btn.dataset.adminPolicyMode === mode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  document.getElementById('admin-policy-mode-desc').textContent = REGISTRATION_POLICY_META[mode].desc;
  document.getElementById('admin-set-allow-user-invite').checked = Boolean(s.allowUserInvite);
  document.getElementById('admin-set-user-invite-auto').checked = Boolean(s.userInviteAutoApprove);
  document.getElementById('admin-set-require-email').checked = Boolean(s.requireEmailOnRegister);
  document.getElementById('admin-set-require-reason').checked = Boolean(s.requireReasonOnApproval);
  document.getElementById('admin-set-user-invite-quota').value = String(s.userInviteQuota ?? 5);
}

/**
 * 提交全站注册与邀请策略配置（对接 `PUT /api/admin/settings`）。
 * @returns {Promise<void>}
 */
export async function handleAdminSaveSettings() {
  const btn = document.getElementById('btn-admin-save-settings');
  const msgEl = document.getElementById('admin-settings-msg');
  const activeModeBtn = document.querySelector('[data-admin-policy-mode].is-active');
  const payload = {
    registrationMode: activeModeBtn ? activeModeBtn.dataset.adminPolicyMode : 'open',
    allowUserInvite: document.getElementById('admin-set-allow-user-invite').checked,
    userInviteAutoApprove: document.getElementById('admin-set-user-invite-auto').checked,
    requireEmailOnRegister: document.getElementById('admin-set-require-email').checked,
    requireReasonOnApproval: document.getElementById('admin-set-require-reason').checked,
    userInviteQuota: Math.max(0, Math.min(100, Number.parseInt(document.getElementById('admin-set-user-invite-quota').value, 10) || 0))
  };

  btn.disabled = true;
  btn.textContent = '保存中…';
  try {
    const res = await apiJson('/api/admin/settings', payload, 'PUT');
    state.admin.settings = res.settings || res.policy || payload;
    state.authPolicy = state.admin.settings;
    renderAdminSettings();
    msgEl.textContent = '策略已保存生效';
    showToast(`全站注册策略已更新为「${REGISTRATION_POLICY_META[payload.registrationMode]?.label || payload.registrationMode}」`);
    loadAdminAuditLogs();
  } catch (err) {
    msgEl.textContent = `保存失败：${err.message}`;
    showToast(`保存策略失败：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '保存策略设置';
  }
}

/**
 * 拉取管理后台「用户审核」队列数据（对接 `GET /api/admin/reviews`）。
 * @returns {Promise<void>}
 */
export async function loadAdminReviews() {
  if (!isCurrentUserAdmin()) return;
  const { status, search } = state.admin.reviewFilter;
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (search.trim()) params.set('search', search.trim());
  try {
    const res = await apiJson(`/api/admin/reviews?${params.toString()}`);
    state.admin.reviews = Array.isArray(res.items) ? res.items : [];
    state.admin.reviewsPendingCount = Number(res.pendingCount ?? state.admin.reviews.filter((u) => u.status === 'pending').length);
    const validIds = new Set(state.admin.reviews.map((u) => u.id));
    state.admin.selectedReviewIds = state.admin.selectedReviewIds.filter((id) => validIds.has(id));
    renderAdminReviews();
  } catch (err) {
    showToast(`读取审核队列失败：${err.message}`);
  }
}

/**
 * 同步「用户审核」子页签中的待审核红金角标与批量已选计数条。
 * @returns {void}
 */
export function syncAdminReviewSelectionUi() {
  const pendingCount = state.admin.reviewsPendingCount;
  const badgeEl = document.getElementById('admin-tab-reviews-badge');
  badgeEl.textContent = String(pendingCount);
  badgeEl.className = `subtab-badge${pendingCount > 0 ? ' is-alert-badge' : ''}`;
  const selCount = state.admin.selectedReviewIds.length;
  document.getElementById('admin-selected-reviews-text').textContent = selCount > 0
    ? `已选 ${selCount} 条注册申请，可一键批量通过或驳回`
    : '已选 0 条注册申请';
}

/**
 * 渲染管理后台「用户审核」注册申请卡片列表（含申请理由、邀请码与单条通过/驳回入口）。
 * @returns {void}
 */
export function renderAdminReviews() {
  syncAdminReviewSelectionUi();
  const container = document.getElementById('admin-reviews-list');
  const items = state.admin.reviews || [];
  const selSet = new Set(state.admin.selectedReviewIds);

  if (!items.length) {
    container.innerHTML = '<div class="folio-box empty-stage" style="margin:0;"><p class="empty-symbol" aria-hidden="true">䷍</p><h3 class="empty-title">当前筛选下暂无注册申请</h3><p class="empty-desc">所有待审核注册申请处理完毕后将实时归档，可切换筛选查看历史已通过或已驳回记录。</p></div>';
    return;
  }

  container.innerHTML = items.map((u) => {
    const isSel = selSet.has(u.id);
    const stMeta = USER_STATUS_META[u.status] || USER_STATUS_META.pending;
    const initial = (u.displayName || u.username || '易').slice(0, 1).toUpperCase();
    const createdStr = u.createdAt ? String(u.createdAt).slice(0, 19).replace('T', ' ') : '';
    const reviewedStr = u.reviewedAt ? String(u.reviewedAt).slice(0, 19).replace('T', ' ') : '';
    const isPending = u.status === 'pending';

    return `<article class="admin-review-card${isSel ? ' is-selected' : ''}" data-review-user-id="${escapeHtml(u.id)}">`
      + `<div class="admin-review-head">`
      + `<label class="admin-user-check-label">`
      + `<input type="checkbox" class="admin-checkbox admin-review-checkbox" value="${escapeHtml(u.id)}"${isSel ? ' checked' : ''} aria-label="选定申请 ${escapeHtml(u.username)}">`
      + `<span class="admin-user-avatar" aria-hidden="true">${escapeHtml(initial)}</span>`
      + `<div class="admin-user-ident">`
      + `<div class="admin-user-title-row">`
      + `<span class="admin-user-display">${escapeHtml(u.displayName || u.username)}</span>`
      + `<span class="admin-status-badge ${stMeta.cls}">${stMeta.label}</span>`
      + (u.inviteCode ? `<span class="rule-tag tone-info">邀请码：${escapeHtml(u.inviteCode)}</span>` : '')
      + `</div>`
      + `<div class="admin-user-sub">@${escapeHtml(u.username)}${u.email ? ` · ${escapeHtml(u.email)}` : ''} · 提交于 ${escapeHtml(createdStr)}</div>`
      + `</div>`
      + `</label>`
      + `<div class="admin-review-actions">`
      + (isPending || u.status === 'rejected'
        ? `<button type="button" class="btn-primary-sm btn-xs btn-admin-review-approve">通过审核</button>`
        : '')
      + (isPending
        ? `<button type="button" class="btn-danger-outline btn-xs btn-admin-review-reject">驳回申请</button>`
        : '')
      + `</div>`
      + `</div>`
      + (u.registerNote ? `<div class="admin-review-note-box"><strong>申请说明：</strong>${escapeHtml(u.registerNote)}</div>` : '')
      + (u.reviewNote || reviewedStr
        ? `<div class="admin-review-audit-line">审核记录：${reviewedStr ? escapeHtml(reviewedStr) : ''}${u.reviewNote ? ` · 意见：${escapeHtml(u.reviewNote)}` : ''}</div>`
        : '')
      + `</article>`;
  }).join('');
}

/**
 * 拉取管理后台「邀请码管理」列表与核销追踪记录（对接 `GET /api/admin/invites`）。
 * @returns {Promise<void>}
 */
export async function loadAdminInvites() {
  if (!isCurrentUserAdmin()) return;
  const { status, search } = state.admin.inviteFilter;
  const params = new URLSearchParams();
  if (status && status !== 'all') params.set('status', status);
  if (search.trim()) params.set('search', search.trim());
  try {
    const res = await apiJson(`/api/admin/invites?${params.toString()}`);
    state.admin.invites = Array.isArray(res.items) ? res.items : [];
    state.admin.invitesTotal = Number(res.total ?? state.admin.invites.length);
    state.admin.invitesActiveCount = Number(res.activeCount ?? state.admin.invites.filter((i) => (i.effectiveStatus || i.status) === 'active').length);
    renderAdminInvites();
  } catch (err) {
    showToast(`读取邀请码列表失败：${err.message}`);
  }
}

/**
 * 渲染管理后台「邀请码管理」列表卡片（含使用进度条、核销受邀用户芯片、一键复制与吊销/启用/删除操作）。
 * @returns {void}
 */
export function renderAdminInvites() {
  document.getElementById('admin-tab-invites-badge').textContent = String(state.admin.invitesActiveCount);
  const container = document.getElementById('admin-invites-list');
  const items = state.admin.invites || [];

  if (!items.length) {
    container.innerHTML = '<div class="folio-box empty-stage" style="grid-column:1/-1;margin:0;"><p class="empty-symbol" aria-hidden="true">䷪</p><h3 class="empty-title">暂无匹配的邀请码</h3><p class="empty-desc">可在上方「生成邀请码」面板批量签发新邀请码，并一键复制分享注册链接。</p></div>';
    return;
  }

  container.innerHTML = items.map((inv) => {
    const eff = inv.effectiveStatus || inv.status || 'active';
    const stMeta = INVITE_STATUS_META[eff] || INVITE_STATUS_META.active;
    const maxUses = Number(inv.maxUses ?? 1);
    const usedCount = Number(inv.usedCount ?? 0);
    const maxLabel = maxUses === 0 ? '不限' : String(maxUses);
    const pct = maxUses > 0 ? Math.min(100, Math.round((usedCount / maxUses) * 100)) : (usedCount > 0 ? 100 : 0);
    const expStr = inv.expiresAt ? String(inv.expiresAt).slice(0, 16).replace('T', ' ') : '永久有效';
    const creator = inv.createdByName || inv.creatorUsername || inv.createdBy || '系统';
    const usages = Array.isArray(inv.usages) ? inv.usages : [];

    return `<article class="admin-invite-card${eff !== 'active' ? ' is-inactive-invite' : ''}" data-admin-invite-id="${escapeHtml(inv.id)}" data-admin-invite-code="${escapeHtml(inv.code)}">`
      + `<div class="admin-invite-card-head">`
      + `<div class="admin-invite-code-group">`
      + `<code class="invite-code-mono is-lg">${escapeHtml(inv.code)}</code>`
      + `<span class="admin-status-badge ${stMeta.cls}">${stMeta.label}</span>`
      + `<span class="admin-role-badge${inv.role === 'admin' ? '' : ' is-user'}">${inv.role === 'admin' ? '管理员' : '普通用户'}</span>`
      + `<span class="rule-tag ${inv.autoApprove ? 'tone-good' : 'tone-warn'}">${inv.autoApprove ? '免审直通' : '需审核'}</span>`
      + `</div>`
      + `<div class="admin-invite-copy-btns">`
      + `<button type="button" class="btn-outline btn-xs btn-admin-inv-copy-code">复制代码</button>`
      + `<button type="button" class="btn-secondary btn-xs btn-admin-inv-copy-link">复制邀请链接</button>`
      + `</div>`
      + `</div>`
      + `<div class="admin-invite-progress-row">`
      + `<span class="box-hint">使用进度：<strong>${usedCount} / ${maxLabel}</strong></span>`
      + `<div class="invite-progress-bar"><span class="invite-progress-fill" style="width:${pct}%"></span></div>`
      + `<span class="box-hint">有效期：${escapeHtml(expStr)}</span>`
      + `</div>`
      + `<div class="admin-invite-meta-row">`
      + `<span>创建者：<strong>${escapeHtml(creator)}</strong></span>`
      + (inv.boundEmail ? `<span>限定邮箱：<code>${escapeHtml(inv.boundEmail)}</code></span>` : '')
      + (inv.note ? `<span>备注：${escapeHtml(inv.note)}</span>` : '')
      + `</div>`
      + (usages.length
        ? `<div class="admin-invite-usages"><span class="box-hint">受邀注册：</span>${usages.map((u) => `<span class="admin-cohort-chip">@${escapeHtml(u.username)}</span>`).join('')}</div>`
        : '')
      + `<div class="admin-user-actions">`
      + (eff === 'active'
        ? `<button type="button" class="btn-danger-outline btn-xs btn-admin-inv-revoke">吊销</button>`
        : (inv.status === 'revoked' ? `<button type="button" class="btn-outline btn-xs btn-admin-inv-enable">重新启用</button>` : ''))
      + `<button type="button" class="btn-ghost btn-xs btn-admin-inv-delete">删除</button>`
      + `</div>`
      + `</article>`;
  }).join('');
}

/**
 * 处理管理员批量生成邀请码提交并高亮展示新生成的邀请码及一键复制入口（对接 `POST /api/admin/invites`）。
 * @param {Event} evt - 表单提交事件。
 * @returns {Promise<void>}
 */
export async function handleAdminCreateInvites(evt) {
  evt.preventDefault();
  const btn = document.getElementById('btn-admin-create-invites');
  const count = Math.max(1, Math.min(20, Number.parseInt(document.getElementById('admin-inv-count').value, 10) || 1));
  const prefix = document.getElementById('admin-inv-prefix').value.trim() || 'YJ';
  const role = document.getElementById('admin-inv-role').value;
  const maxUses = Number.parseInt(document.getElementById('admin-inv-max-uses').value, 10);
  const expiresInDays = Number.parseInt(document.getElementById('admin-inv-expires').value, 10);
  const boundEmail = document.getElementById('admin-inv-bound-email').value.trim();
  const note = document.getElementById('admin-inv-note').value.trim();
  const autoApprove = document.getElementById('admin-inv-auto-approve').checked;

  btn.disabled = true;
  btn.textContent = '生成中…';
  try {
    const res = await apiJson('/api/admin/invites', {
      count,
      prefix,
      role,
      autoApprove,
      maxUses: Number.isFinite(maxUses) ? maxUses : 1,
      expiresInDays: Number.isFinite(expiresInDays) && expiresInDays > 0 ? expiresInDays : undefined,
      boundEmail: boundEmail || undefined,
      note: note || undefined
    });
    const created = Array.isArray(res.items) ? res.items : (res.invite ? [res.invite] : []);
    state.admin.recentlyCreatedInvites = created;
    const box = document.getElementById('admin-inv-created-box');
    const listEl = document.getElementById('admin-inv-created-list');
    listEl.innerHTML = created.map((inv) => (
      `<div class="admin-inv-created-chip">`
      + `<code class="invite-code-mono">${escapeHtml(inv.code)}</code>`
      + `<button type="button" class="link-btn btn-copy-created-link" data-code="${escapeHtml(inv.code)}">复制链接</button>`
      + `</div>`
    )).join('');
    box.classList.remove('is-hidden');
    document.getElementById('admin-inv-bound-email').value = '';
    document.getElementById('admin-inv-note').value = '';
    showToast(`已成功签发 ${created.length} 枚邀请码`);
    await Promise.all([loadAdminOverviewOnly(), loadAdminInvites(), loadAdminAuditLogs()]);
  } catch (err) {
    showToast(`生成邀请码失败：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '立即生成邀请码';
  }
}

/**
 * 加载单用户深度详情与治理面板数据（对接 `GET /api/admin/users/:id/data`：活跃会话、邀请链与名下邀请码）。
 * @param {string} userId - 目标用户 ID。
 * @returns {Promise<void>}
 */
export async function loadAdminUserDetail(userId) {
  if (!isCurrentUserAdmin() || !userId) return;
  try {
    const res = await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/data`);
    state.admin.userDetailCache[userId] = res;
    renderAdminUsers();
  } catch (err) {
    showToast(`加载用户详情失败：${err.message}`);
  }
}

/**
 * 执行管理员对用户的批量治理动作（批量通过 / 驳回 / 启用 / 禁用 / 调整角色，对接 `POST /api/admin/users/batch-action`）。
 * @param {string[]} userIds - 目标用户 ID 数组。
 * @param {'approve'|'reject'|'enable'|'disable'|'set_role'} action - 批量治理动作。
 * @param {object} [extra={}] - 附加字段（如 `role` 或 `reviewNote`）。
 * @returns {Promise<boolean>} 是否成功提交执行。
 */
export async function runAdminBatchUserAction(userIds, action, extra = {}) {
  if (!userIds.length) {
    showToast('请先勾选至少一位目标用户');
    return false;
  }
  try {
    const res = await apiJson('/api/admin/users/batch-action', {
      userIds,
      action,
      ...extra
    });
    const skippedNote = res.skippedIds?.length ? `，保护跳过 ${res.skippedIds.length} 项` : '';
    showToast(`批量操作完成：生效 ${res.affectedCount ?? 0} 位用户${skippedNote}`);
    await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminReviews(), loadAdminAuditLogs()]);
    return true;
  } catch (err) {
    showToast(`批量操作失败：${err.message}`);
    return false;
  }
}

/**
 * 管理员导出单个用户完整脱敏数据 JSON（对接 `GET /api/admin/users/:id/export`）。
 * @param {string} userId - 目标用户 ID。
 * @param {string} username - 用户名（用于导出文件名）。
 * @returns {Promise<void>}
 */
export async function handleAdminExportSingleUser(userId, username) {
  try {
    const headers = { Accept: 'application/json' };
    if (state.storagePrefs.token && !state.serverSyncState?.connected && (!state.storagePrefs.accountServer || state.storagePrefs.accountServer === window.location.origin)) {
      headers.Authorization = `Bearer ${state.storagePrefs.token}`;
    }
    const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/export`, {
      method: 'GET',
      headers,
      credentials: 'same-origin'
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    const jsonText = await res.text();
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `易道卷宗-用户数据-${username || userId}-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showToast(`已导出用户「${username || userId}」的脱敏数据 JSON`);
    loadAdminAuditLogs();
  } catch (err) {
    showToast(`导出单用户数据失败：${err.message}`);
  }
}

/**
 * 管理员导出「用户数据稽核」中已勾选的卦录数据集 JSON（对接 `POST /api/admin/readings/export`）。
 * @returns {Promise<void>}
 */
export async function handleAdminExportSelectedReadings() {
  const chartIds = [...state.admin.selectedChartIds];
  const userIds = chartIds.length ? undefined : (state.admin.selectedUserIds.length ? [...state.admin.selectedUserIds] : undefined);
  if (!chartIds.length && !userIds) {
    showToast('请先勾选需要导出的卦录记录');
    return;
  }
  try {
    const res = await apiJson('/api/admin/readings/export', {
      chartIds: chartIds.length ? chartIds : undefined,
      userIds
    });
    const blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `易道卷宗-所选卦录数据-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${res.total ?? chartIds.length} 条所选卦录数据 JSON`);
    loadAdminAuditLogs();
  } catch (err) {
    showToast(`导出所选数据失败：${err.message}`);
  }
}

/**
 * 管理员批量删除「用户数据稽核」中已勾选的卦录记录（对接 `POST /api/admin/readings/batch-delete`）。
 * @returns {Promise<void>}
 */
export async function handleAdminBatchDeleteReadings() {
  const chartIds = [...state.admin.selectedChartIds];
  if (!chartIds.length) {
    showToast('请先勾选需要删除的卦录记录');
    return;
  }
  const confirmed = await openConfirmDialog({
    title: '批量删除所选卦录',
    message: `确定要永久删除已勾选的 ${chartIds.length} 条用户卦录吗？`,
    detail: '关联的验卦反馈与 AI 解卦对话记录将同步清除，操作不可撤销。',
    confirmText: '确认批量删除',
    danger: true
  });
  if (!confirmed) return;

  try {
    const items = chartIds.map((chartId) => ({
      chartId,
      ownerId: state.admin.selectedChartMeta[chartId]?.ownerId || undefined
    }));
    const res = await apiJson('/api/admin/readings/batch-delete', { items, chartIds });
    state.admin.selectedChartIds = [];
    state.admin.selectedChartMeta = {};
    showToast(`已批量删除 ${res.deletedCount ?? chartIds.length} 条卦录记录`);
    await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminReadings(), loadAdminAuditLogs()]);
  } catch (err) {
    showToast(`批量删除失败：${err.message}`);
  }
}

/**
 * 按筛选条件拉取全站用户列表与统计指标。
 * @returns {Promise<void>}
 */
export async function loadAdminUsers() {
  if (!isCurrentUserAdmin()) return;
  const params = new URLSearchParams();
  const { search, role, status } = state.admin.userFilter;
  if (search.trim()) params.set('search', search.trim());
  if (role) params.set('role', role);
  if (status) params.set('status', status);
  const query = params.toString();
  const res = await apiJson(`/api/admin/users${query ? `?${query}` : ''}`);
  state.admin.users = Array.isArray(res) ? res : (Array.isArray(res.items) ? res.items : (Array.isArray(res.users) ? res.users : []));
  renderAdminUsers();
  renderAdminCohortSummary();
}

/**
 * 按选定用户范围、流派、验卦状态与关键词拉取跨用户卦录稽核列表。
 * @returns {Promise<void>}
 */
export async function loadAdminReadings() {
  if (!isCurrentUserAdmin()) return;
  const f = state.admin.dataFilter;
  const params = new URLSearchParams();
  if (f.userScope === 'selected' && state.admin.selectedUserIds.length) {
    params.set('userIds', state.admin.selectedUserIds.join(','));
  } else if (f.userScope.startsWith('user:')) {
    params.set('userIds', f.userScope.slice(5));
  }
  if (f.mode) params.set('mode', f.mode);
  if (f.outcome) params.set('outcome', f.outcome);
  if (f.onlyVerified) params.set('onlyVerified', 'true');
  if (f.search.trim()) params.set('search', f.search.trim());
  params.set('limit', '120');

  const res = await apiJson(`/api/admin/readings?${params.toString()}`);
  state.admin.readings = Array.isArray(res.items) ? res.items : (Array.isArray(res) ? res : []);
  state.admin.readingsTotal = Number.isFinite(res.total) ? res.total : state.admin.readings.length;
  renderAdminReadings();
}

/**
 * 拉取管理员定向决策优化提案与历史审计日志。
 * @returns {Promise<void>}
 */
export async function loadAdminOptimizations() {
  if (!isCurrentUserAdmin()) return;
  const res = await apiJson('/api/admin/strategy/optimizations');
  state.admin.optimizations = Array.isArray(res.items) ? res.items : (Array.isArray(res) ? res : []);
  renderAdminOptimizations();
}

/**
 * 按操作类型、执行状态与关键词拉取全站安全审计日志（对接 `GET /api/admin/audit-logs`）。
 * @returns {Promise<void>}
 */
export async function loadAdminAuditLogs() {
  if (!isCurrentUserAdmin()) return;
  const f = state.admin.auditFilter;
  const params = new URLSearchParams();
  if (f.action) params.set('action', f.action);
  if (f.status) params.set('status', f.status);
  if (f.search.trim()) params.set('search', f.search.trim());
  params.set('limit', '100');

  try {
    const res = await apiJson(`/api/admin/audit-logs?${params.toString()}`);
    state.admin.auditLogs = Array.isArray(res.items) ? res.items : (Array.isArray(res) ? res : []);
    state.admin.auditTotal = Number.isFinite(res.total) ? res.total : state.admin.auditLogs.length;
    renderAdminAuditLogs();
  } catch (err) {
    state.admin.auditLogs = [];
    state.admin.auditTotal = 0;
    renderAdminAuditLogs(err.message);
  }
}

/**
 * 渲染管理后台第 4 子页签「安全审计日志」紧凑表格与语义动作徽章。
 * @param {string} [errorMsg=''] - 可选拉取异常文案。
 * @returns {void}
 */
export function renderAdminAuditLogs(errorMsg = '') {
  const logs = state.admin.auditLogs || [];
  const total = state.admin.auditTotal || logs.length;
  const badgeEl = document.getElementById('admin-tab-audit-badge');
  const summaryEl = document.getElementById('admin-audit-summary');
  const tbodyEl = document.getElementById('admin-audit-table-body');
  const emptyEl = document.getElementById('admin-audit-empty');
  const wrapEl = tbodyEl?.closest('.admin-audit-table-wrap');
  if (!tbodyEl || !emptyEl) return;

  badgeEl.textContent = String(total);
  summaryEl.textContent = errorMsg ? `加载提示：${errorMsg}` : `共 ${total} 条审计记录`;

  if (!logs.length) {
    tbodyEl.innerHTML = '';
    if (wrapEl) wrapEl.classList.add('is-hidden');
    emptyEl.classList.remove('is-hidden');
    return;
  }

  if (wrapEl) wrapEl.classList.remove('is-hidden');
  emptyEl.classList.add('is-hidden');

  tbodyEl.innerHTML = logs.map((row) => {
    const timeText = (row.createdAt || row.created_at || '').slice(0, 19).replace('T', ' ');
    const actor = row.actorUsername || row.actor_username || row.actorId || row.actor_id || '系统';
    const actionKey = row.action || '';
    const actionMeta = AUDIT_ACTION_META[actionKey] || { label: actionKey || '未知动作', tone: '' };
    const statusRaw = String(row.status || 'ok').toLowerCase();
    const isOk = statusRaw === 'ok' || statusRaw === 'success';
    const targetType = row.targetType || row.target_type || '';
    const targetId = row.targetId || row.target_id || '';
    const targetText = targetType || targetId ? `${targetType}${targetType && targetId ? ':' : ''}${targetId}` : '—';
    const ipText = row.ip || '—';
    const reqId = row.requestId || row.request_id || '';
    const shortReqId = reqId ? reqId.slice(0, 8) : '';
    const rawDetail = row.detail !== undefined
      ? row.detail
      : (row.detail_json ? row.detail_json : '');
    let detailSummary = '—';
    if (rawDetail && typeof rawDetail === 'object') {
      const pairs = Object.entries(rawDetail)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .slice(0, 5)
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
      detailSummary = pairs.length ? pairs.join(' · ') : '—';
    } else if (typeof rawDetail === 'string' && rawDetail.trim()) {
      detailSummary = rawDetail.trim();
    }

    return `<tr>`
      + `<td class="audit-time-cell">${escapeHtml(timeText || '—')}</td>`
      + `<td class="audit-actor-cell">${escapeHtml(actor)}</td>`
      + `<td><span class="audit-action-badge${actionMeta.tone ? ` tone-${actionMeta.tone}` : ''}" title="${escapeHtml(actionKey)}">${escapeHtml(actionMeta.label)}</span></td>`
      + `<td><span class="audit-status-pill ${isOk ? 'is-ok' : 'is-failed'}">${isOk ? '成功' : '失败'}</span></td>`
      + `<td class="audit-target-cell">${escapeHtml(targetText)}</td>`
      + `<td class="audit-trace-cell" title="${escapeHtml(reqId ? `Request-ID: ${reqId}` : ipText)}">${escapeHtml(ipText)}${shortReqId ? ` · #${escapeHtml(shortReqId)}` : ''}</td>`
      + `<td class="audit-detail-cell">${escapeHtml(detailSummary)}</td>`
      + `</tr>`;
  }).join('');
}

/**
 * 调用 `GET /api/admin/backup` 导出全站脱敏备份 JSON 快照（不含密码哈希与会话令牌）。
 * @returns {Promise<void>}
 */
export async function handleAdminExportBackup() {
  if (!isCurrentUserAdmin()) return;
  const btn = document.getElementById('btn-admin-backup-export');
  btn.disabled = true;
  btn.textContent = '正在导出备份…';
  try {
    const headers = { Accept: 'application/json' };
    if (state.storagePrefs.token && !state.serverSyncState?.connected && (!state.storagePrefs.accountServer || state.storagePrefs.accountServer === window.location.origin)) {
      headers.Authorization = `Bearer ${state.storagePrefs.token}`;
    }
    const res = await fetch('/api/admin/backup', {
      method: 'GET',
      headers,
      credentials: 'same-origin'
    });
    if (res.status === 401) {
      handleAuthExpiredSession();
      return;
    }
    if (res.status === 429) {
      const waitSec = Number.parseInt(res.headers.get('retry-after') || '', 10) || 10;
      showToast(notifyRateLimit(waitSec));
      return;
    }
    if (!res.ok) {
      const ct = res.headers.get('content-type') || '';
      const errData = ct.includes('application/json') ? await res.json() : {};
      throw new Error(errData.error || `备份导出失败（HTTP ${res.status}）`);
    }
    const jsonText = await res.text();
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `易道卷宗-全站脱敏备份-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showToast('已导出全站脱敏备份 JSON（不含密码哈希与会话令牌）');
    loadAdminAuditLogs();
  } catch (err) {
    showToast(`导出全站备份失败：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '导出全站脱敏备份';
  }
}

/**
 * 渲染管理后台顶部 4 格 Bento KPI 卡片（含可点击朱砂高亮「待审核申请数」卡及有效邀请码统计）。
 * @returns {void}
 */
export function renderAdminOverview() {
  const ov = state.admin.overview || {};
  const totalUsers = ov.totalUsers ?? 0;
  const activeUsers = ov.activeUsersCount ?? ov.activeUsers ?? 0;
  const disabledUsers = ov.disabledUsersCount ?? ov.disabledUsers ?? 0;
  const rejectedUsers = ov.rejectedUsersCount ?? 0;
  const pendingUsers = ov.pendingUsersCount ?? state.admin.reviewsPendingCount ?? 0;
  const totalReadings = ov.totalReadings ?? 0;
  const verifiedReadings = ov.verifiedReadings ?? 0;
  const accText = ov.globalAccuracyRate != null ? `${Math.round(ov.globalAccuracyRate * 100)}%` : '—';
  const avgText = ov.averageScore != null ? `均分 ${Number(ov.averageScore).toFixed(1)}★` : '尚无评分';
  const verifyCoverage = totalReadings > 0 ? `${Math.round((verifiedReadings / totalReadings) * 100)}%` : '0%';
  const activeInvites = ov.activeInvitesCount ?? state.admin.invitesActiveCount ?? 0;

  state.admin.reviewsPendingCount = Number(pendingUsers);
  const revBadge = document.getElementById('admin-tab-reviews-badge');
  if (revBadge) {
    revBadge.textContent = String(pendingUsers);
    revBadge.className = `subtab-badge${pendingUsers > 0 ? ' is-alert-badge' : ''}`;
  }
  const invBadge = document.getElementById('admin-tab-invites-badge');
  if (invBadge) invBadge.textContent = String(activeInvites);

  document.getElementById('admin-kpi-grid').innerHTML =
    `<div class="kpi-card"><div class="kpi-label">注册用户总数</div><div class="kpi-value">${escapeHtml(totalUsers)}</div><div class="kpi-sub">活跃 ${escapeHtml(activeUsers)} · 禁用 ${escapeHtml(disabledUsers)}${rejectedUsers ? ` · 驳回 ${escapeHtml(rejectedUsers)}` : ''}</div></div>`
    + `<button type="button" class="kpi-card kpi-card-btn${pendingUsers > 0 ? ' is-pending-alert' : ''}" data-admin-kpi-jump="reviews"><div class="kpi-label">待审核申请数</div><div class="kpi-value">${escapeHtml(pendingUsers)}</div><div class="kpi-sub">${pendingUsers > 0 ? '点击前往「用户审核」立即处理 →' : '当前无积压注册申请'}</div></button>`
    + `<div class="kpi-card"><div class="kpi-label">全站累计卦例</div><div class="kpi-value">${escapeHtml(totalReadings)}</div><div class="kpi-sub">已验 ${escapeHtml(verifiedReadings)} 条 · 验卦率 ${escapeHtml(verifyCoverage)}</div></div>`
    + `<div class="kpi-card is-accent"><div class="kpi-label">全站综合准确率</div><div class="kpi-value">${escapeHtml(accText)}</div><div class="kpi-sub">${escapeHtml(avgText)} · 有效邀请码 ${escapeHtml(activeInvites)} 枚</div></div>`;
}

/**
 * 同步用户管理子页签中的已选状态栏、页签计数以及数据稽核页的用户下拉选项。
 * @returns {void}
 */
export function syncAdminUserSelectionUi() {
  const selCount = state.admin.selectedUserIds.length;
  document.getElementById('admin-tab-users-badge').textContent = String(state.admin.users.length);
  document.getElementById('admin-selected-users-text').textContent = selCount > 0
    ? `已选 ${selCount} 位用户（可批量启禁/调整角色、稽核数据或定向决策更新）`
    : '已选 0 位用户（勾选用户即可批量治理、筛选数据或定向推送策略）';

  const selectEl = document.getElementById('admin-data-user-filter');
  const prevVal = state.admin.dataFilter.userScope || 'all';
  const options = [
    `<option value="all"${prevVal === 'all' ? ' selected' : ''}>全部用户</option>`,
    selCount > 0
      ? `<option value="selected"${prevVal === 'selected' ? ' selected' : ''}>当前已选用户（${selCount} 位）</option>`
      : ''
  ];
  state.admin.users.forEach((u) => {
    const val = `user:${u.id}`;
    options.push(`<option value="${escapeHtml(val)}"${prevVal === val ? ' selected' : ''}>${escapeHtml(u.displayName || u.username)} (@${escapeHtml(u.username)})</option>`);
  });
  selectEl.innerHTML = options.join('');
  if (prevVal === 'selected' && selCount === 0) {
    state.admin.dataFilter.userScope = 'all';
    selectEl.value = 'all';
  }
}

/**
 * 渲染管理后台「用户管理」多选卡片列表及内联「用户详情与数据管理」展开面板。
 * @returns {void}
 */
export function renderAdminUsers() {
  syncAdminUserSelectionUi();
  const container = document.getElementById('admin-users-list');
  const me = getActiveUser();
  const selSet = new Set(state.admin.selectedUserIds);

  if (!state.admin.users.length) {
    container.innerHTML = '<div class="folio-box empty-stage" style="grid-column:1/-1;margin:0;"><p class="empty-symbol" aria-hidden="true">䷌</p><h3 class="empty-title">暂无匹配用户</h3><p class="empty-desc">调整上方关键词、角色或状态筛选条件，或点击「+ 新建用户账号」创建新成员。</p><button type="button" class="btn-outline btn-xs btn-admin-reset-user-filters">重置筛选条件</button></div>';
    return;
  }

  container.innerHTML = state.admin.users.map((u) => {
    const isSel = selSet.has(u.id);
    const isAdminUser = u.role === 'admin';
    const isDisabled = u.status === 'disabled';
    const isPending = u.status === 'pending';
    const stMeta = USER_STATUS_META[u.status] || USER_STATUS_META.active;
    const isSelf = me && me.id === u.id;
    const accStr = u.accuracyRate != null ? `${Math.round(u.accuracyRate * 100)}%` : '—';
    const stratVer = u.activeStrategyVersion ?? 1;
    const initial = (u.displayName || u.username || '易').slice(0, 1).toUpperCase();
    const detailOpen = state.admin.expandedDetailUserId === u.id;
    const detailData = detailOpen ? state.admin.userDetailCache[u.id] : null;
    const lastLoginStr = u.lastLoginAt ? String(u.lastLoginAt).slice(0, 16).replace('T', ' ') : '尚未登录';
    const inviteSource = u.inviterName
      ? `由 ${u.inviterName} 邀请`
      : (u.inviteCode ? `邀请码 ${u.inviteCode}` : '自主注册');

    let detailHtml = '';
    if (detailOpen) {
      if (!detailData) {
        detailHtml = '<div class="admin-user-detail-panel"><span class="box-hint">正在加载该用户的会话与邀请链详情…</span></div>';
      } else {
        const sessions = Array.isArray(detailData.sessions) ? detailData.sessions : [];
        const invitedUsers = Array.isArray(detailData.invitedUsers) ? detailData.invitedUsers : [];
        const inviter = detailData.inviter;
        const userInvites = Array.isArray(detailData.invitations) ? detailData.invitations : [];
        detailHtml = `<div class="admin-user-detail-panel">`
          + `<div class="admin-user-detail-grid">`
          + `<div><strong>邀请链：</strong>${inviter ? `上游邀请人 @${escapeHtml(inviter.username)}` : escapeHtml(inviteSource)} · 下游受邀 ${invitedUsers.length} 人 · 创建邀请码 ${userInvites.length} 枚</div>`
          + (u.bio ? `<div><strong>个人简介：</strong>${escapeHtml(u.bio)}</div>` : '')
          + (u.registerNote ? `<div><strong>注册说明：</strong>${escapeHtml(u.registerNote)}</div>` : '')
          + (u.reviewNote ? `<div><strong>审核意见：</strong>${escapeHtml(u.reviewNote)}</div>` : '')
          + `</div>`
          + `<div class="admin-detail-sessions-box">`
          + `<div class="admin-detail-subhead"><span>活跃设备会话（${sessions.length} 台）</span>`
          + `<button type="button" class="btn-danger-outline btn-xs btn-admin-user-kick-sessions"${!sessions.length ? ' disabled' : ''}>强踢全部会话</button></div>`
          + (sessions.length
            ? `<div class="admin-detail-sessions-list">${sessions.map((s) => (
              `<div class="admin-detail-session-row"><span>${escapeHtml(s.deviceLabel || '终端设备')}</span><span class="mono-text">${escapeHtml(s.ip || '本地')} · ${escapeHtml(String(s.lastSeenAt || s.createdAt || '').slice(0, 16).replace('T', ' '))}</span></div>`
            )).join('')}</div>`
            : '<div class="box-hint">当前无活跃登录会话</div>')
          + `</div>`
          + `<div class="admin-detail-gov-actions">`
          + `<button type="button" class="btn-outline btn-xs btn-admin-user-export">导出该用户数据 JSON</button>`
          + `<button type="button" class="btn-danger-outline btn-xs btn-admin-user-clear-data">清理该用户业务数据</button>`
          + `</div>`
          + `</div>`;
      }
    }

    return `<article class="admin-user-card${isSel ? ' is-selected' : ''}${isDisabled ? ' is-disabled-card' : ''}${detailOpen ? ' is-expanded' : ''}" data-admin-user-id="${escapeHtml(u.id)}">`
      + `<div class="admin-user-card-head">`
      + `<label class="admin-user-check-label">`
      + `<input type="checkbox" class="admin-checkbox admin-user-checkbox" value="${escapeHtml(u.id)}"${isSel ? ' checked' : ''} aria-label="选定用户 ${escapeHtml(u.username)}">`
      + `<span class="admin-user-avatar${isAdminUser ? ' is-admin' : ''}" aria-hidden="true">${escapeHtml(initial)}</span>`
      + `<div class="admin-user-ident">`
      + `<div class="admin-user-title-row">`
      + `<span class="admin-user-display">${escapeHtml(u.displayName || u.username)}</span>`
      + `<span class="admin-role-badge${isAdminUser ? '' : ' is-user'}">${isAdminUser ? '管理员' : '普通用户'}</span>`
      + `<span class="admin-status-badge ${stMeta.cls}">${stMeta.label}</span>`
      + (isSelf ? '<span class="cat-pill">当前登录</span>' : '')
      + `</div>`
      + `<div class="admin-user-sub">@${escapeHtml(u.username)}${u.email ? ` · ${escapeHtml(u.email)}` : ''}</div>`
      + `<div class="admin-user-extra-meta"><span>来源：${escapeHtml(inviteSource)}</span><span>最近登录：${escapeHtml(lastLoginStr)}${u.loginCount ? ` (${u.loginCount}次)` : ''}</span></div>`
      + `</div>`
      + `</label>`
      + `</div>`
      + `<div class="admin-user-metrics">`
      + `<div class="admin-metric-cell"><span class="admin-metric-k">卦录总数</span><span class="admin-metric-v">${escapeHtml(u.readingsCount ?? 0)}</span></div>`
      + `<div class="admin-metric-cell"><span class="admin-metric-k">已验样本</span><span class="admin-metric-v">${escapeHtml(u.verifiedCount ?? 0)}</span></div>`
      + `<div class="admin-metric-cell"><span class="admin-metric-k">准确率</span><span class="admin-metric-v">${escapeHtml(accStr)}</span></div>`
      + `<div class="admin-metric-cell"><span class="admin-metric-k">当前策略</span><span class="admin-metric-v">v${escapeHtml(stratVer)}</span></div>`
      + `</div>`
      + `<div class="admin-user-actions">`
      + `<button type="button" class="btn-outline btn-xs btn-admin-user-detail">${detailOpen ? '收起详情' : '详情与治理'}</button>`
      + `<button type="button" class="btn-outline btn-xs btn-admin-user-data">查看卦录</button>`
      + (isPending
        ? `<button type="button" class="btn-primary-sm btn-xs btn-admin-user-approve">通过</button>`
          + `<button type="button" class="btn-danger-outline btn-xs btn-admin-user-reject">驳回</button>`
        : `<button type="button" class="btn-outline btn-xs btn-admin-user-role"${isSelf ? ' disabled title="不可降权自身"' : ''}>${isAdminUser ? '降为普通' : '升为管理员'}</button>`
          + `<button type="button" class="btn-outline btn-xs btn-admin-user-status"${isSelf ? ' disabled title="不可禁用自身"' : ''}>${isDisabled ? '启用账号' : '禁用账号'}</button>`)
      + `<button type="button" class="btn-outline btn-xs btn-admin-user-reset-pwd">重置密码</button>`
      + (!isSelf ? `<button type="button" class="btn-ghost btn-xs btn-admin-user-delete">删除</button>` : '')
      + `</div>`
      + detailHtml
      + `</article>`;
  }).join('');
}

/**
 * 同步用户数据稽核子页签的已勾选举证计数条与徽章。
 * @returns {void}
 */
export function syncAdminChartSelectionUi() {
  const count = state.admin.selectedChartIds.length;
  document.getElementById('admin-tab-data-badge').textContent = String(state.admin.readingsTotal);
  const ownerSet = new Set(
    state.admin.selectedChartIds
      .map((cid) => state.admin.selectedChartMeta[cid]?.ownerId)
      .filter(Boolean)
  );
  document.getElementById('admin-selected-charts-text').textContent = count > 0
    ? `已选 ${count} 条举证记录${ownerSet.size ? `（涉及 ${ownerSet.size} 位用户）` : ''} → 可直接生成定向决策更新`
    : '已选 0 条举证记录（勾选特定卦录以精准驱动定向决策更新）';
}

/**
 * 渲染管理后台「用户数据稽核」跨用户卦录列表、勾选举证复选框与内联验卦编辑器。
 * @returns {void}
 */
export function renderAdminReadings() {
  syncAdminChartSelectionUi();
  const container = document.getElementById('admin-readings-list');
  const selCharts = new Set(state.admin.selectedChartIds);

  if (!state.admin.readings.length) {
    container.innerHTML = '<div class="folio-box empty-stage" style="margin:0;"><p class="empty-symbol" aria-hidden="true">䷿</p><h3 class="empty-title">暂无匹配的跨用户卦录</h3><p class="empty-desc">调整上方用户、流派或验卦状态筛选条件，或让用户完成起卦验卦后刷新查看。</p><button type="button" class="btn-outline btn-xs btn-admin-reset-data-filters">重置筛选条件</button></div>';
    return;
  }

  container.innerHTML = state.admin.readings.map((item) => {
    const cid = item.chartId;
    const ownerId = item.ownerId || '';
    const rowKey = `${ownerId}|${cid}`;
    const isSel = selCharts.has(cid);
    const schoolName = SCHOOL_CONFIG[item.mode]?.shortName || item.mode || '易学';
    const hexDesc = item.bianName && item.bianName !== item.benName
      ? `${item.benName} 之 ${item.bianName}`
      : `${item.benName || '卦盘'}（静卦）`;
    const v = item.verification || null;
    const outcome = v?.outcome || 'pending';
    const scoreText = v?.accuracyScore ? ` · ${v.accuracyScore}★` : '';
    const timingText = v?.timingMatch && v.timingMatch !== 'na' ? `应期：${TIMING_LABELS[v.timingMatch] || v.timingMatch}` : '';
    const tags = Array.isArray(v?.feedbackTags) ? v.feedbackTags : [];
    const aiCount = Number(item.interpretationsCount ?? item.aiCount ?? 0);
    const stratVer = item.strategyVersion ?? item.strategyVersionId ?? 1;
    const createdText = item.createdAt ? String(item.createdAt).slice(0, 16).replace('T', ' ') : '';
    const ownerLabel = item.ownerDisplayName || item.ownerUsername || ownerId || '本地';
    const verifyOpen = state.admin.expandedVerifyChartKey === rowKey;

    return `<article class="admin-reading-card${isSel ? ' is-selected' : ''}" data-admin-chart-id="${escapeHtml(cid)}" data-admin-owner-id="${escapeHtml(ownerId)}">`
      + `<div class="admin-reading-main">`
      + `<input type="checkbox" class="admin-checkbox admin-reading-checkbox" value="${escapeHtml(cid)}"${isSel ? ' checked' : ''} aria-label="勾选卦录 ${escapeHtml(cid)}">`
      + `<div class="admin-reading-body">`
      + `<div class="admin-reading-head">`
      + `<div class="admin-reading-tags">`
      + `<span class="admin-owner-chip">${escapeHtml(ownerLabel)}${item.ownerUsername ? ` (@${escapeHtml(item.ownerUsername)})` : ''}</span>`
      + `<span class="school-pill">${escapeHtml(schoolName)}</span>`
      + `<span class="cat-pill">${escapeHtml(item.categoryName || item.categoryId || '综合')}</span>`
      + `<span class="strategy-mini-badge">v${escapeHtml(stratVer)}</span>`
      + `<span class="verify-status-pill is-${escapeHtml(outcome)}">${escapeHtml(OUTCOME_LABELS[outcome] || outcome)}${escapeHtml(scoreText)}</span>`
      + (aiCount > 0 ? `<span class="rule-tag tone-good">AI · ${aiCount}</span>` : '')
      + `</div>`
      + `<div class="admin-reading-actions">`
      + `<button type="button" class="btn-outline btn-xs btn-admin-reading-verify">${verifyOpen ? '收起验卦编辑' : '查看/编辑验卦'}</button>`
      + `<button type="button" class="btn-ghost btn-xs btn-admin-reading-delete">删除记录</button>`
      + `</div>`
      + `</div>`
      + `<h4 class="admin-reading-title">${escapeHtml(hexDesc)} — ${escapeHtml(item.question || '未填写占问')}</h4>`
      + `<div class="admin-reading-meta">`
      + `<span class="chart-id-code">#${escapeHtml(cid)}</span>`
      + `<span>${escapeHtml(createdText)}</span>`
      + (timingText ? `<span>${escapeHtml(timingText)}</span>` : '')
      + (tags.length ? tags.map((t) => `<span class="rule-tag${POSITIVE_FEEDBACK_TAGS.has(t) ? ' tone-good' : ' tone-warn'}">${escapeHtml(t)}</span>`).join('') : '')
      + `</div>`
      + `</div>`
      + `</div>`
      + (verifyOpen
        ? `<div class="admin-verify-editor">${buildVerifyFormHtml(cid, v, ownerId || 'local')}</div>`
        : '')
      + `</article>`;
  }).join('');
}

/**
 * 渲染管理后台「选定样本决策更新」顶部的样本范围芯片总览与下发目标状态。
 * @returns {void}
 */
export function renderAdminCohortSummary() {
  const userMap = new Map(state.admin.users.map((u) => [u.id, u]));
  const usersEl = document.getElementById('admin-cohort-users-chips');
  const chartsEl = document.getElementById('admin-cohort-charts-chips');

  if (!state.admin.selectedUserIds.length) {
    usersEl.innerHTML = '<span class="box-hint">未指定特定用户（默认纳入全站所有用户，或点击右上角去选用户）</span>';
  } else {
    usersEl.innerHTML = state.admin.selectedUserIds.map((uid) => {
      const u = userMap.get(uid);
      const label = u ? `${u.displayName || u.username} (@${u.username})` : uid;
      return `<span class="admin-cohort-chip">${escapeHtml(label)}<button type="button" class="admin-chip-remove" data-remove-cohort-user="${escapeHtml(uid)}" aria-label="移除用户 ${escapeHtml(label)}">×</button></span>`;
    }).join('');
  }

  if (!state.admin.selectedChartIds.length) {
    chartsEl.innerHTML = '<span class="box-hint">未勾选单条卦录（将自动采用所选用户或全站的全部已验卦记录）</span>';
  } else {
    chartsEl.innerHTML = state.admin.selectedChartIds.map((cid) => {
      const meta = state.admin.selectedChartMeta[cid];
      const title = meta?.benName ? `${cid} · ${meta.benName}` : cid;
      return `<span class="admin-cohort-chip is-chart" title="${escapeHtml(title)}">${escapeHtml(cid)}<button type="button" class="admin-chip-remove" data-remove-cohort-chart="${escapeHtml(cid)}" aria-label="移除卦录 ${escapeHtml(cid)}">×</button></span>`;
    }).join('');
  }

  setAdminTargetScope(state.admin.targetScope);
}

/**
 * 渲染管理后台「选定样本决策更新」的提案审阅卡片与历史审计日志。
 * @returns {void}
 */
export function renderAdminOptimizations() {
  const runs = state.admin.optimizations || [];
  const pendingCount = runs.filter((r) => r.status === 'proposed').length;
  const badgeEl = document.getElementById('admin-tab-decision-badge');
  badgeEl.textContent = String(pendingCount > 0 ? pendingCount : runs.length);
  badgeEl.className = `subtab-badge${pendingCount > 0 ? ' is-partial' : ''}`;

  const listEl = document.getElementById('admin-optimizations-list');
  if (!runs.length) {
    listEl.innerHTML = '<div class="ai-empty-hint">尚无管理员定向决策优化记录。勾选目标用户或验卦记录后，点击上方「生成 AI 决策优化提案（先审阅）」即可生成带字段级 Diff 的优化方案。</div>';
    return;
  }

  const userMap = new Map(state.admin.users.map((u) => [u.id, u]));

  listEl.innerHTML = runs.map((run) => {
    const statusText = run.status === 'rolled_back' ? '已回退' : run.status === 'applied' ? (run.targetScope === 'global_default' ? '默认模板已更新' : '服务端已下发') : run.status === 'rejected' ? '已驳回' : '待审阅提案';
    const statusCls = run.status === 'rolled_back' ? '' : run.status === 'applied' ? 'is-accurate' : run.status === 'rejected' ? 'is-inaccurate' : 'is-partial';
    const diffs = Array.isArray(run.diff) ? run.diff : [];
    const evidenceIds = Array.isArray(run.evidenceChartIds)
      ? run.evidenceChartIds
      : (Array.isArray(run.selectedChartIds) ? run.selectedChartIds : []);
    const selectedUserIds = Array.isArray(run.selectedUserIds) ? run.selectedUserIds : [];
    const warnings = Array.isArray(run.warnings) ? run.warnings : (Array.isArray(run.metrics?.warnings) ? run.metrics.warnings : []);
    const modeLabel = run.analyzerMode === 'ai' ? 'AI 智能诊断' : '确定性统计优化器';
    const scopeKey = run.targetScope || 'global_default';
    const scopeLabel = ADMIN_SCOPE_META[scopeKey]?.label || scopeKey;
    const cohortSummary = run.metrics?.cohortSummary || run.cohortSummary || null;
    const sampleCount = run.sampleCount ?? cohortSummary?.verifiedCount ?? evidenceIds.length;
    const accText = cohortSummary?.accuracyRate != null ? ` · 样本准确率 ${Math.round(cohortSummary.accuracyRate * 100)}%` : '';
    const avgScoreVal = cohortSummary?.averageScore ?? run.metrics?.averageScore;
    const avgScoreText = avgScoreVal != null ? ` · 均分 ${Number(avgScoreVal).toFixed(1)}★` : '';
    const operatorText = run.operatorDisplayName || run.operatorUsername || '';
    const appliedAffected = run.metrics?.appliedResult?.affectedUserCount;

    const diffTableHtml = diffs.length
      ? `<div class="opt-diff-table-wrap"><table class="opt-diff-table">`
        + `<thead><tr><th>策略参数项</th><th>原值 → 建议值</th></tr></thead>`
        + `<tbody>${diffs.map((d) => (
          `<tr>`
          + `<td><strong>${escapeHtml(d.label || d.path)}</strong><div class="box-hint mono-input" style="font-size:0.72rem;">${escapeHtml(d.path)}</div></td>`
          + `<td><span class="diff-before">${escapeHtml(formatStrategyParamVal(d.before))}</span><span class="diff-arrow">→</span><span class="diff-after">${escapeHtml(formatStrategyParamVal(d.after))}</span></td>`
          + `</tr>`
        )).join('')}</tbody></table></div>`
      : '<p class="box-hint">本次定向分析未触发数值参数调整（当前参数已匹配选定样本表现）。</p>';

    const userNames = selectedUserIds.map((uid) => {
      const u = userMap.get(uid);
      return u ? (u.displayName || u.username) : uid;
    });

    return `<article class="opt-run-card is-${escapeHtml(run.status || 'proposed')}" data-admin-run-id="${escapeHtml(run.id)}">`
      + `<div class="opt-run-head">`
      + `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:7px;">`
      + `<strong>定向决策提案 #${escapeHtml(run.id)}</strong>`
      + `<span class="verify-status-pill ${statusCls}">${statusText}</span>`
      + `<span class="school-pill">${escapeHtml(scopeLabel)}</span>`
      + `<span class="cat-pill">${escapeHtml(modeLabel)}</span>`
      + `</div>`
      + `<span class="box-hint">${escapeHtml(String(run.createdAt || '').slice(0, 19).replace('T', ' '))}</span>`
      + `</div>`
      + `<div class="admin-opt-meta-strip">`
      + `<span><strong>分析样本：</strong>${escapeHtml(sampleCount)} 条已验卦${escapeHtml(accText)}${escapeHtml(avgScoreText)}</span>`
      + `<span><strong>提案所选用户：</strong>${userNames.length ? escapeHtml(userNames.join('、')) : '未按用户勾选'}</span>`
      + (operatorText ? `<span><strong>操作管理员：</strong>${escapeHtml(operatorText)}</span>` : '')
      + (Number.isInteger(appliedAffected) ? `<span><strong>下发时更改的已有账号：</strong>${appliedAffected} 位${scopeKey === 'global_default' ? '（仅更新默认模板）' : '（非设备签收数）'}</span>` : '')
      + `</div>`
      + (run.diagnosisMarkdown ? `<div class="md-body" style="margin-bottom:9px;">${renderSafeMarkdown(run.diagnosisMarkdown)}</div>` : '')
      + (run.rationale ? `<p class="box-hint" style="margin:0 0 8px;">核心诊断依据：${escapeHtml(run.rationale)}</p>` : '')
      + diffTableHtml
      + (warnings.length ? `<div class="opt-warnings-box"><strong>安全护栏裁剪提醒：</strong>${warnings.map(escapeHtml).join('；')}</div>` : '')
      + `<div class="opt-actions-row">`
      + `<div class="evidence-id-list">`
      + `<span class="box-hint">举证样本：</span>`
      + (evidenceIds.length
        ? evidenceIds.map((cid) => `<span class="admin-cohort-chip is-chart">${escapeHtml(cid)}</span>`).join('')
        : '<span class="box-hint">无</span>')
      + `</div>`
      + (run.status === 'proposed'
        ? `<div style="display:flex;flex-wrap:wrap;gap:8px;">`
          + `<button type="button" class="btn-primary-sm btn-admin-apply-proposal">采纳并下发生效</button>`
          + `<button type="button" class="btn-ghost btn-admin-reject-proposal">驳回提案</button>`
          + `</div>`
        : run.status === 'applied'
          ? '<button type="button" class="btn-outline btn-admin-rollback-proposal">回退本次下发</button>'
          : '')
      + `</div>`
      + `</article>`;
  }).join('');
}

/**
 * 处理管理员在「用户管理」中提交新建用户表单。
 * @param {Event} evt - 表单提交事件。
 * @returns {Promise<void>}
 */
export async function handleAdminCreateUser(evt) {
  evt.preventDefault();
  const btn = document.getElementById('btn-admin-create-user');
  const msgEl = document.getElementById('admin-create-user-msg');
  const username = document.getElementById('admin-new-username').value.trim();
  const displayName = document.getElementById('admin-new-display-name').value.trim();
  const email = document.getElementById('admin-new-email').value.trim();
  const password = document.getElementById('admin-new-password').value;
  const role = document.getElementById('admin-new-role').value;

  if (!username || password.length < 6) {
    msgEl.textContent = '请填写用户名与至少 6 位初始密码';
    return;
  }

  btn.disabled = true;
  msgEl.textContent = '正在创建用户…';
  try {
    await apiJson('/api/admin/users', {
      username,
      displayName: displayName || username,
      email: email || undefined,
      password,
      role
    });
    document.getElementById('admin-create-user-form').reset();
    document.getElementById('admin-create-user-details').open = false;
    msgEl.textContent = '';
    showToast(`已成功创建用户「${displayName || username}」`);
    await Promise.all([loadAdminOverviewOnly(), loadAdminUsers()]);
  } catch (err) {
    msgEl.textContent = `创建失败：${err.message}`;
    showToast(`新建用户失败：${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

/**
 * 触发 POST /api/admin/strategy/optimize 对选定用户与举证记录执行定向决策优化，支持先审阅或一键下发。
 * @param {boolean} apply - true 表示分析后直接下发生效，false 表示生成提案待管理员审阅。
 * @returns {Promise<void>}
 */
export async function runAdminDecisionOptimize(apply) {
  const statusEl = document.getElementById('admin-opt-status-msg');
  const btnPropose = document.getElementById('btn-admin-opt-propose');
  const btnApply = document.getElementById('btn-admin-opt-apply');
  const focusNote = document.getElementById('admin-opt-focus-note').value.trim();
  const preferAi = document.getElementById('admin-opt-prefer-ai').checked;
  const targetScope = state.admin.targetScope || 'global_default';
  const userIds = [...state.admin.selectedUserIds];
  const chartIds = [...state.admin.selectedChartIds];

  if (targetScope === 'selected_users' && !userIds.length && !chartIds.length) {
    statusEl.classList.remove('is-hidden');
    statusEl.textContent = '下发目标为「推送至所选用户」时，请先在「用户管理」勾选目标用户或勾选其卦录记录。';
    showToast('请先勾选至少一位目标用户');
    return;
  }

  btnPropose.disabled = true;
  btnApply.disabled = true;
  statusEl.classList.remove('is-hidden');
  statusEl.textContent = apply
    ? '正在基于选定样本分析偏差并直接下发最新决策策略…'
    : '正在基于选定样本分析偏差并生成字段级 Diff 优化提案…';

  try {
    const res = await apiJson('/api/admin/strategy/optimize', {
      userIds: userIds.length ? userIds : undefined,
      chartIds: chartIds.length ? chartIds : undefined,
      targetScope,
      apply,
      preferAi,
      focusNote: focusNote || undefined
    });

    if (res.ok === false || res.needsFeedback) {
      statusEl.textContent = res.message || '所选范围内暂无已验卦反馈样本，请先筛选含验卦记录的用户或补充验卦反馈。';
      showToast(statusEl.textContent);
      return;
    }

    const diffLen = Array.isArray(res.run?.diff) ? res.run.diff.length : 0;
    const sampleCount = res.run?.sampleCount ?? res.cohortSummary?.verifiedCount ?? 0;
    if (apply && res.appliedResult) {
      const affected = res.appliedResult.affectedUserCount ?? 0;
      const scopeLabel = ADMIN_SCOPE_META[res.appliedResult.targetScope || targetScope]?.label || targetScope;
      statusEl.textContent = `已完成定向分析（样本 ${sampleCount} 例，调整 ${diffLen} 项参数）并按「${scopeLabel}」下发生效（已有账号 ${affected} 位变更）。`;
      showToast('定向决策优化已下发生效');
    } else {
      statusEl.textContent = `定向决策提案 #${res.run?.id ?? ''} 已生成（分析 ${sampleCount} 条已验样本，提出 ${diffLen} 项参数调整），请在下方审阅 Diff 后采纳下发或驳回。`;
      showToast('已生成定向决策优化提案，请审阅');
    }

    await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminOptimizations()]);
    if (apply) {
      const currentRes = await apiJson('/api/strategy/current');
      state.activeStrategy = currentRes.strategy || currentRes;
      refreshHeaderStatus();
    }
  } catch (err) {
    statusEl.textContent = `定向决策优化失败：${err.message}`;
    showToast(`定向决策优化失败：${err.message}`);
  } finally {
    btnPropose.disabled = false;
    btnApply.disabled = false;
  }
}

/**
 * 绑定管理后台全部交互事件（子页签、用户筛选/新建/多选/操作、数据稽核筛选/勾选/删除、样本芯片与定向决策下发）。
 * @returns {void}
 */
export function bindAdminEvents() {
  document.getElementById('btn-admin-refresh').addEventListener('click', () => loadAdminDashboard());
  document.getElementById('btn-admin-backup-export').addEventListener('click', handleAdminExportBackup);
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchAdminTab(btn.dataset.adminTab));
  });
  document.getElementById('admin-kpi-grid').addEventListener('click', (evt) => {
    const jumpCard = evt.target.closest('[data-admin-kpi-jump]');
    if (jumpCard) switchAdminTab(jumpCard.dataset.adminKpiJump);
  });

  // 子页签 1：用户管理筛选、批量治理与新建
  let userSearchTimer = null;
  document.getElementById('admin-user-search').addEventListener('input', (evt) => {
    state.admin.userFilter.search = evt.target.value;
    window.clearTimeout(userSearchTimer);
    userSearchTimer = window.setTimeout(() => loadAdminUsers(), 200);
  });
  document.getElementById('admin-user-role-filter').addEventListener('change', (evt) => {
    state.admin.userFilter.role = evt.target.value;
    loadAdminUsers();
  });
  document.getElementById('admin-user-status-filter').addEventListener('change', (evt) => {
    state.admin.userFilter.status = evt.target.value;
    loadAdminUsers();
  });
  document.getElementById('admin-create-user-form').addEventListener('submit', handleAdminCreateUser);

  document.getElementById('btn-admin-select-all-users').addEventListener('click', () => {
    state.admin.selectedUserIds = state.admin.users.map((u) => u.id);
    renderAdminUsers();
    renderAdminCohortSummary();
  });
  document.getElementById('btn-admin-invert-users').addEventListener('click', () => {
    const selSet = new Set(state.admin.selectedUserIds);
    state.admin.users.forEach((u) => {
      if (selSet.has(u.id)) selSet.delete(u.id);
      else selSet.add(u.id);
    });
    state.admin.selectedUserIds = [...selSet];
    renderAdminUsers();
    renderAdminCohortSummary();
  });
  document.getElementById('btn-admin-clear-users').addEventListener('click', () => {
    state.admin.selectedUserIds = [];
    renderAdminUsers();
    renderAdminCohortSummary();
  });
  document.getElementById('btn-admin-batch-enable').addEventListener('click', () => {
    runAdminBatchUserAction([...state.admin.selectedUserIds], 'enable');
  });
  document.getElementById('btn-admin-batch-disable').addEventListener('click', async () => {
    if (!state.admin.selectedUserIds.length) {
      showToast('请先勾选至少一位目标用户');
      return;
    }
    const ok = await openConfirmDialog({
      title: '批量禁用所选用户',
      message: `确定要禁用已选的 ${state.admin.selectedUserIds.length} 位用户吗？`,
      detail: '当前操作管理员与最后一个活跃管理员将受安全护栏保护自动跳过。',
      confirmText: '确认批量禁用',
      danger: true
    });
    if (ok) runAdminBatchUserAction([...state.admin.selectedUserIds], 'disable');
  });
  document.getElementById('btn-admin-batch-role-user').addEventListener('click', () => {
    runAdminBatchUserAction([...state.admin.selectedUserIds], 'set_role', { role: 'user' });
  });
  document.getElementById('btn-admin-batch-role-admin').addEventListener('click', () => {
    runAdminBatchUserAction([...state.admin.selectedUserIds], 'set_role', { role: 'admin' });
  });
  document.getElementById('btn-admin-view-selected-data').addEventListener('click', () => {
    state.admin.dataFilter.userScope = state.admin.selectedUserIds.length ? 'selected' : 'all';
    syncAdminUserSelectionUi();
    switchAdminTab('data');
  });
  document.getElementById('btn-admin-goto-decision-from-users').addEventListener('click', () => {
    if (state.admin.selectedUserIds.length && state.admin.targetScope === 'global_default') {
      state.admin.targetScope = 'selected_users';
    }
    switchAdminTab('decision');
  });

  // 用户列表复选框与行内详情/治理委托
  document.getElementById('admin-users-list').addEventListener('change', (evt) => {
    const cb = evt.target.closest('.admin-user-checkbox');
    if (!cb) return;
    const uid = cb.value;
    const set = new Set(state.admin.selectedUserIds);
    if (cb.checked) set.add(uid);
    else set.delete(uid);
    state.admin.selectedUserIds = [...set];
    cb.closest('.admin-user-card')?.classList.toggle('is-selected', cb.checked);
    syncAdminUserSelectionUi();
    renderAdminCohortSummary();
  });

  document.getElementById('admin-users-list').addEventListener('click', async (evt) => {
    if (evt.target.closest('.btn-admin-reset-user-filters')) {
      state.admin.userFilter = { search: '', role: '', status: '' };
      document.getElementById('admin-user-search').value = '';
      document.getElementById('admin-user-role-filter').value = '';
      document.getElementById('admin-user-status-filter').value = '';
      loadAdminUsers();
      return;
    }

    const card = evt.target.closest('[data-admin-user-id]');
    if (!card) return;
    const userId = card.dataset.adminUserId;
    const user = state.admin.users.find((u) => u.id === userId);
    if (!user) return;

    if (evt.target.closest('.btn-admin-user-detail')) {
      state.admin.expandedDetailUserId = state.admin.expandedDetailUserId === userId ? null : userId;
      renderAdminUsers();
      if (state.admin.expandedDetailUserId === userId) {
        loadAdminUserDetail(userId);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-user-data')) {
      state.admin.dataFilter.userScope = `user:${userId}`;
      syncAdminUserSelectionUi();
      switchAdminTab('data');
      return;
    }

    if (evt.target.closest('.btn-admin-user-approve')) {
      const pr = await showAppPrompt({
        title: '通过用户注册审核',
        message: `确认批准用户「${user.displayName || user.username}」(@${user.username}) 的注册申请？`,
        confirmText: '批准通过',
        input: { label: '审核意见（可选）', placeholder: '例如：资料核验通过', required: false }
      });
      if (!pr.confirmed) return;
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/approve`, { reviewNote: pr.value || undefined });
        showToast(`已通过「${user.displayName || user.username}」的注册审核`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminReviews(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`审核通过失败：${err.message}`);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-user-reject')) {
      const pr = await showAppPrompt({
        title: '驳回用户注册申请',
        message: `确定驳回「${user.displayName || user.username}」(@${user.username}) 的注册申请？`,
        confirmText: '确认驳回',
        danger: true,
        input: { label: '驳回理由（将展示给申请人）', placeholder: '例：邀请信息不符或暂不符合准入要求', required: false }
      });
      if (!pr.confirmed) return;
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/reject`, { reviewNote: pr.value || undefined });
        showToast(`已驳回「${user.displayName || user.username}」的注册申请`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminReviews(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`驳回申请失败：${err.message}`);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-user-role')) {
      const nextRole = user.role === 'admin' ? 'user' : 'admin';
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}`, { role: nextRole }, 'PUT');
        showToast(`已将「${user.displayName || user.username}」角色更新为${nextRole === 'admin' ? '管理员' : '普通用户'}`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`调整角色失败：${err.message}`);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-user-status')) {
      const nextStatus = user.status === 'disabled' ? 'active' : 'disabled';
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}`, { status: nextStatus }, 'PUT');
        showToast(`已${nextStatus === 'disabled' ? '禁用' : '启用'}用户「${user.displayName || user.username}」`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`更新状态失败：${err.message}`);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-user-reset-pwd')) {
      const pr = await showAppPrompt({
        title: '重置用户登录密码',
        message: `正在为「${user.displayName || user.username}」(@${user.username}) 重置登录密码。`,
        detail: '重置后请通过安全渠道告知新密码，并建议提醒用户尽快修改。',
        confirmText: '保存新密码',
        input: { label: '新密码（至少 6 位）', placeholder: '请输入至少 6 位新密码', type: 'password', required: true, minLength: 6 }
      });
      if (!pr.confirmed) return;
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}`, { resetPassword: pr.value }, 'PUT');
        showToast(`已重置「${user.displayName || user.username}」的登录密码`);
        loadAdminAuditLogs();
      } catch (err) {
        showToast(`重置密码失败：${err.message}`);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-user-kick-sessions')) {
      const ok = await openConfirmDialog({
        title: '强制踢出该用户全部会话',
        message: `确定立即吊销「${user.displayName || user.username}」(@${user.username}) 的全部活跃设备会话吗？`,
        detail: '该用户在所有终端上将立即失去登录态，需重新输入密码认证。',
        confirmText: '确认强踢下线',
        danger: true
      });
      if (!ok) return;
      try {
        const res = await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/sessions`, undefined, 'DELETE');
        showToast(`已强踢该用户 ${res.revokedCount ?? 0} 个活跃会话`);
        await Promise.all([loadAdminUserDetail(userId), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`强踢会话失败：${err.message}`);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-user-export')) {
      handleAdminExportSingleUser(userId, user.username);
      return;
    }

    if (evt.target.closest('.btn-admin-user-clear-data')) {
      const ok = await openConfirmDialog({
        title: '清理单用户业务数据',
        message: `确定清空「${user.displayName || user.username}」(@${user.username}) 名下的全部卦录、验卦与 AI 解卦记录吗？`,
        detail: '账号本身将保留，仅清空其业务数据；此操作不可恢复。',
        confirmText: '确认清理数据',
        danger: true
      });
      if (!ok) return;
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/data`, undefined, 'DELETE');
        showToast(`已清理「${user.displayName || user.username}」名下业务数据`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminUserDetail(userId), loadAdminReadings(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`清理用户数据失败：${err.message}`);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-user-delete')) {
      const confirmed = await openConfirmDialog({
        title: '永久删除用户账号',
        message: `确定要删除用户「${user.displayName || user.username}」(@${user.username}) 吗？`,
        detail: `将同步清除该用户名下 ${user.readingsCount ?? 0} 条卦录、验卦复盘与全部登录会话，此操作不可恢复。`,
        confirmText: '确认删除用户',
        danger: true
      });
      if (!confirmed) return;
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}`, undefined, 'DELETE');
        state.admin.selectedUserIds = state.admin.selectedUserIds.filter((id) => id !== userId);
        if (state.admin.expandedDetailUserId === userId) state.admin.expandedDetailUserId = null;
        delete state.admin.userDetailCache[userId];
        showToast(`已删除用户「${user.displayName || user.username}」及其名下数据`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminReadings(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`删除用户失败：${err.message}`);
      }
    }
  });

  // 子页签 2：用户审核与全站注册策略设置
  document.querySelectorAll('[data-admin-policy-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.adminPolicyMode;
      document.querySelectorAll('[data-admin-policy-mode]').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-checked', String(active));
      });
      document.getElementById('admin-policy-mode-desc').textContent = REGISTRATION_POLICY_META[mode]?.desc || '';
    });
  });
  document.getElementById('btn-admin-save-settings').addEventListener('click', handleAdminSaveSettings);

  document.getElementById('admin-review-status-filter').addEventListener('change', (evt) => {
    state.admin.reviewFilter.status = evt.target.value;
    loadAdminReviews();
  });
  let reviewSearchTimer = null;
  document.getElementById('admin-review-search').addEventListener('input', (evt) => {
    state.admin.reviewFilter.search = evt.target.value;
    window.clearTimeout(reviewSearchTimer);
    reviewSearchTimer = window.setTimeout(() => loadAdminReviews(), 200);
  });
  document.getElementById('btn-admin-reviews-refresh').addEventListener('click', () => loadAdminReviews());

  document.getElementById('btn-admin-select-all-reviews').addEventListener('click', () => {
    state.admin.selectedReviewIds = state.admin.reviews.map((u) => u.id);
    renderAdminReviews();
  });
  document.getElementById('btn-admin-clear-reviews').addEventListener('click', () => {
    state.admin.selectedReviewIds = [];
    renderAdminReviews();
  });
  document.getElementById('btn-admin-batch-approve').addEventListener('click', async () => {
    if (!state.admin.selectedReviewIds.length) {
      showToast('请先勾选至少一条注册申请');
      return;
    }
    const ok = await runAdminBatchUserAction([...state.admin.selectedReviewIds], 'approve');
    if (ok) state.admin.selectedReviewIds = [];
  });
  document.getElementById('btn-admin-batch-reject').addEventListener('click', async () => {
    if (!state.admin.selectedReviewIds.length) {
      showToast('请先勾选至少一条注册申请');
      return;
    }
    const pr = await showAppPrompt({
      title: '批量驳回注册申请',
      message: `确定要批量驳回已选的 ${state.admin.selectedReviewIds.length} 条注册申请吗？`,
      confirmText: '确认批量驳回',
      danger: true,
      input: { label: '统一驳回理由（可选）', placeholder: '将统一写入审核意见供申请人查看', required: false }
    });
    if (!pr.confirmed) return;
    const ok = await runAdminBatchUserAction([...state.admin.selectedReviewIds], 'reject', { reviewNote: pr.value || undefined });
    if (ok) state.admin.selectedReviewIds = [];
  });

  document.getElementById('admin-reviews-list').addEventListener('change', (evt) => {
    const cb = evt.target.closest('.admin-review-checkbox');
    if (!cb) return;
    const set = new Set(state.admin.selectedReviewIds);
    if (cb.checked) set.add(cb.value);
    else set.delete(cb.value);
    state.admin.selectedReviewIds = [...set];
    cb.closest('.admin-review-card')?.classList.toggle('is-selected', cb.checked);
    syncAdminReviewSelectionUi();
  });

  document.getElementById('admin-reviews-list').addEventListener('click', async (evt) => {
    const card = evt.target.closest('[data-review-user-id]');
    if (!card) return;
    const uid = card.dataset.reviewUserId;
    const u = state.admin.reviews.find((item) => item.id === uid);
    if (!u) return;

    if (evt.target.closest('.btn-admin-review-approve')) {
      const pr = await showAppPrompt({
        title: '通过注册审核',
        message: `批准「${u.displayName || u.username}」(@${u.username}) 成为活跃用户？`,
        confirmText: '确认通过',
        input: { label: '审核意见（可选）', placeholder: '留空则直接批准开通', required: false }
      });
      if (!pr.confirmed) return;
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(uid)}/approve`, { reviewNote: pr.value || undefined });
        showToast(`已审核通过「${u.displayName || u.username}」`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminReviews(), loadAdminUsers(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`通过审核失败：${err.message}`);
      }
      return;
    }

    if (evt.target.closest('.btn-admin-review-reject')) {
      const pr = await showAppPrompt({
        title: '驳回注册申请',
        message: `确定驳回「${u.displayName || u.username}」(@${u.username}) 的注册申请？`,
        confirmText: '确认驳回',
        danger: true,
        input: { label: '拒绝理由（可选）', placeholder: '输入拒绝原因，用户登录时可见', required: false }
      });
      if (!pr.confirmed) return;
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(uid)}/reject`, { reviewNote: pr.value || undefined });
        showToast(`已驳回「${u.displayName || u.username}」的申请`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminReviews(), loadAdminUsers(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`驳回申请失败：${err.message}`);
      }
    }
  });

  // 子页签 3：邀请码管理
  document.getElementById('admin-invite-create-form').addEventListener('submit', handleAdminCreateInvites);
  document.getElementById('btn-admin-copy-new-invites').addEventListener('click', () => {
    const links = state.admin.recentlyCreatedInvites.map((inv) => `${inv.code}  ${buildInviteShareUrl(inv.code)}`);
    if (links.length) copyTextToClipboard(links.join('\n'), `已复制全部 ${links.length} 条邀请链接`);
  });
  document.getElementById('btn-admin-close-new-invites').addEventListener('click', () => {
    document.getElementById('admin-inv-created-box').classList.add('is-hidden');
  });
  document.getElementById('admin-inv-created-list').addEventListener('click', (evt) => {
    const btn = evt.target.closest('.btn-copy-created-link');
    if (btn) copyTextToClipboard(buildInviteShareUrl(btn.dataset.code), `已复制邀请链接（${btn.dataset.code}）`);
  });
  document.getElementById('admin-invite-status-filter').addEventListener('change', (evt) => {
    state.admin.inviteFilter.status = evt.target.value;
    loadAdminInvites();
  });
  let invSearchTimer = null;
  document.getElementById('admin-invite-search').addEventListener('input', (evt) => {
    state.admin.inviteFilter.search = evt.target.value;
    window.clearTimeout(invSearchTimer);
    invSearchTimer = window.setTimeout(() => loadAdminInvites(), 200);
  });
  document.getElementById('btn-admin-invites-refresh').addEventListener('click', () => loadAdminInvites());

  document.getElementById('admin-invites-list').addEventListener('click', async (evt) => {
    const card = evt.target.closest('[data-admin-invite-id]');
    if (!card) return;
    const invId = card.dataset.adminInviteId;
    const code = card.dataset.adminInviteCode;

    if (evt.target.closest('.btn-admin-inv-copy-code')) {
      copyTextToClipboard(code, `已复制邀请码：${code}`);
      return;
    }
    if (evt.target.closest('.btn-admin-inv-copy-link')) {
      copyTextToClipboard(buildInviteShareUrl(code), `已复制完整邀请链接（${code}）`);
      return;
    }
    if (evt.target.closest('.btn-admin-inv-revoke')) {
      try {
        await apiJson(`/api/admin/invites/${encodeURIComponent(invId)}`, { status: 'revoked' }, 'PUT');
        showToast(`已吊销邀请码 ${code}`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminInvites(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`吊销失败：${err.message}`);
      }
      return;
    }
    if (evt.target.closest('.btn-admin-inv-enable')) {
      try {
        await apiJson(`/api/admin/invites/${encodeURIComponent(invId)}`, { status: 'active' }, 'PUT');
        showToast(`已重新启用邀请码 ${code}`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminInvites(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`启用失败：${err.message}`);
      }
      return;
    }
    if (evt.target.closest('.btn-admin-inv-delete')) {
      const ok = await openConfirmDialog({
        title: '删除邀请码记录',
        message: `确定永久删除邀请码「${code}」吗？`,
        detail: '删除后该邀请码将不可再核销，已注册用户账号不受影响。',
        confirmText: '确认删除',
        danger: true
      });
      if (!ok) return;
      try {
        await apiJson(`/api/admin/invites/${encodeURIComponent(invId)}`, undefined, 'DELETE');
        showToast(`已删除邀请码 ${code}`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminInvites(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`删除邀请码失败：${err.message}`);
      }
    }
  });

  // 子页签 4：用户数据稽核筛选、勾选、导出与批量删除
  document.getElementById('admin-data-user-filter').addEventListener('change', (evt) => {
    state.admin.dataFilter.userScope = evt.target.value;
    loadAdminReadings();
  });
  document.getElementById('admin-data-mode-filter').addEventListener('change', (evt) => {
    state.admin.dataFilter.mode = evt.target.value;
    loadAdminReadings();
  });
  document.getElementById('admin-data-outcome-filter').addEventListener('change', (evt) => {
    state.admin.dataFilter.outcome = evt.target.value;
    loadAdminReadings();
  });
  document.getElementById('admin-data-only-verified').addEventListener('change', (evt) => {
    state.admin.dataFilter.onlyVerified = evt.target.checked;
    loadAdminReadings();
  });
  let dataSearchTimer = null;
  document.getElementById('admin-data-search').addEventListener('input', (evt) => {
    state.admin.dataFilter.search = evt.target.value;
    window.clearTimeout(dataSearchTimer);
    dataSearchTimer = window.setTimeout(() => loadAdminReadings(), 200);
  });
  document.getElementById('btn-admin-data-refresh').addEventListener('click', () => loadAdminReadings());

  document.getElementById('btn-admin-select-all-charts').addEventListener('click', () => {
    const set = new Set(state.admin.selectedChartIds);
    state.admin.readings.forEach((item) => {
      set.add(item.chartId);
      state.admin.selectedChartMeta[item.chartId] = {
        ownerId: item.ownerId,
        ownerUsername: item.ownerUsername,
        ownerDisplayName: item.ownerDisplayName,
        benName: item.benName
      };
    });
    state.admin.selectedChartIds = [...set];
    renderAdminReadings();
    renderAdminCohortSummary();
  });
  document.getElementById('btn-admin-invert-charts').addEventListener('click', () => {
    const set = new Set(state.admin.selectedChartIds);
    state.admin.readings.forEach((item) => {
      if (set.has(item.chartId)) {
        set.delete(item.chartId);
        delete state.admin.selectedChartMeta[item.chartId];
      } else {
        set.add(item.chartId);
        state.admin.selectedChartMeta[item.chartId] = {
          ownerId: item.ownerId,
          ownerUsername: item.ownerUsername,
          ownerDisplayName: item.ownerDisplayName,
          benName: item.benName
        };
      }
    });
    state.admin.selectedChartIds = [...set];
    renderAdminReadings();
    renderAdminCohortSummary();
  });
  document.getElementById('btn-admin-select-verified-charts').addEventListener('click', () => {
    const set = new Set(state.admin.selectedChartIds);
    state.admin.readings.forEach((item) => {
      if (item.verification && item.verification.outcome && item.verification.outcome !== 'pending') {
        set.add(item.chartId);
        state.admin.selectedChartMeta[item.chartId] = {
          ownerId: item.ownerId,
          ownerUsername: item.ownerUsername,
          ownerDisplayName: item.ownerDisplayName,
          benName: item.benName
        };
      }
    });
    state.admin.selectedChartIds = [...set];
    renderAdminReadings();
    renderAdminCohortSummary();
  });
  document.getElementById('btn-admin-clear-charts').addEventListener('click', () => {
    state.admin.selectedChartIds = [];
    state.admin.selectedChartMeta = {};
    renderAdminReadings();
    renderAdminCohortSummary();
  });
  document.getElementById('btn-admin-export-selected-charts').addEventListener('click', handleAdminExportSelectedReadings);
  document.getElementById('btn-admin-delete-selected-charts').addEventListener('click', handleAdminBatchDeleteReadings);
  document.getElementById('btn-admin-goto-decision-from-data').addEventListener('click', () => {
    switchAdminTab('decision');
  });

  document.getElementById('admin-readings-list').addEventListener('change', (evt) => {
    const cb = evt.target.closest('.admin-reading-checkbox');
    if (!cb) return;
    const cid = cb.value;
    const item = state.admin.readings.find((r) => r.chartId === cid);
    const set = new Set(state.admin.selectedChartIds);
    if (cb.checked) {
      set.add(cid);
      if (item) {
        state.admin.selectedChartMeta[cid] = {
          ownerId: item.ownerId,
          ownerUsername: item.ownerUsername,
          ownerDisplayName: item.ownerDisplayName,
          benName: item.benName
        };
      }
    } else {
      set.delete(cid);
      delete state.admin.selectedChartMeta[cid];
    }
    state.admin.selectedChartIds = [...set];
    cb.closest('.admin-reading-card')?.classList.toggle('is-selected', cb.checked);
    syncAdminChartSelectionUi();
    renderAdminCohortSummary();
  });

  document.getElementById('admin-readings-list').addEventListener('click', async (evt) => {
    if (evt.target.closest('.btn-admin-reset-data-filters')) {
      state.admin.dataFilter = { userScope: 'all', mode: '', outcome: '', onlyVerified: false, search: '' };
      document.getElementById('admin-data-user-filter').value = 'all';
      document.getElementById('admin-data-mode-filter').value = '';
      document.getElementById('admin-data-outcome-filter').value = '';
      document.getElementById('admin-data-only-verified').checked = false;
      document.getElementById('admin-data-search').value = '';
      loadAdminReadings();
      return;
    }

    const card = evt.target.closest('[data-admin-chart-id]');
    if (!card) return;
    const cid = card.dataset.adminChartId;
    const ownerId = card.dataset.adminOwnerId || '';
    const rowKey = `${ownerId}|${cid}`;

    if (evt.target.closest('.btn-admin-reading-verify')) {
      state.admin.expandedVerifyChartKey = state.admin.expandedVerifyChartKey === rowKey ? null : rowKey;
      renderAdminReadings();
      return;
    }

    if (evt.target.closest('.btn-admin-reading-delete')) {
      const targetItem = state.admin.readings.find((r) => r.chartId === cid && (r.ownerId || '') === ownerId);
      const confirmed = await openConfirmDialog({
        title: '删除用户卦录记录',
        message: `确定要删除卦录「${targetItem?.benName || cid}」吗？`,
        detail: `编号：#${cid}${targetItem?.question ? ` · 占问：${targetItem.question}` : ''}。删除后将同时移除其关联验卦与 AI 对话。`,
        confirmText: '确认删除记录',
        danger: true
      });
      if (!confirmed) return;
      try {
        const qs = ownerId ? `?ownerId=${encodeURIComponent(ownerId)}` : '';
        await apiJson(`/api/admin/readings/${encodeURIComponent(cid)}${qs}`, undefined, 'DELETE');
        state.admin.selectedChartIds = state.admin.selectedChartIds.filter((id) => id !== cid);
        delete state.admin.selectedChartMeta[cid];
        showToast(`已删除卦录 #${cid}`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminReadings(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`删除记录失败：${err.message}`);
      }
    }
  });

  // 子页签 3：选定样本芯片移除、范围分段器、提案生成与采纳/驳回
  document.getElementById('admin-cohort-summary-box').addEventListener('click', (evt) => {
    const rmUser = evt.target.closest('[data-remove-cohort-user]');
    if (rmUser) {
      const uid = rmUser.dataset.removeCohortUser;
      state.admin.selectedUserIds = state.admin.selectedUserIds.filter((id) => id !== uid);
      renderAdminUsers();
      renderAdminCohortSummary();
      return;
    }
    const rmChart = evt.target.closest('[data-remove-cohort-chart]');
    if (rmChart) {
      const cid = rmChart.dataset.removeCohortChart;
      state.admin.selectedChartIds = state.admin.selectedChartIds.filter((id) => id !== cid);
      delete state.admin.selectedChartMeta[cid];
      renderAdminReadings();
      renderAdminCohortSummary();
    }
  });

  document.getElementById('btn-admin-back-to-users').addEventListener('click', () => switchAdminTab('users'));
  document.getElementById('btn-admin-back-to-data').addEventListener('click', () => switchAdminTab('data'));
  document.getElementById('btn-admin-cohort-clear-all').addEventListener('click', () => {
    state.admin.selectedUserIds = [];
    state.admin.selectedChartIds = [];
    state.admin.selectedChartMeta = {};
    renderAdminUsers();
    renderAdminReadings();
    renderAdminCohortSummary();
    showToast('已清空样本限定，将分析全站全部已验卦样本');
  });

  document.querySelectorAll('[data-admin-target-scope]').forEach((btn) => {
    btn.addEventListener('click', () => setAdminTargetScope(btn.dataset.adminTargetScope));
  });
  document.getElementById('btn-admin-opt-propose').addEventListener('click', () => runAdminDecisionOptimize(false));
  document.getElementById('btn-admin-opt-apply').addEventListener('click', () => runAdminDecisionOptimize(true));

  document.getElementById('admin-optimizations-list').addEventListener('click', async (evt) => {
    const card = evt.target.closest('[data-admin-run-id]');
    if (!card) return;
    const runId = Number(card.dataset.adminRunId);
    const run = state.admin.optimizations.find((r) => Number(r.id) === runId);

    const rollbackBtn = evt.target.closest('.btn-admin-rollback-proposal');
    if (rollbackBtn) {
      const scope = ADMIN_SCOPE_META[run?.targetScope]?.label || '原下发范围';
      if (!await openConfirmDialog({
        title: `回退定向决策 #${runId}？`,
        message: `将「${scope}」恢复到本次下发前各自的策略版本。`,
        detail: '不会删除卦录或历史策略。若任一目标已切换版本，本次操作不会修改任何目标。',
        confirmText: '确认回退', danger: true
      })) return;
      rollbackBtn.disabled = true;
      try {
        await apiJson(`/api/admin/strategy/optimizations/${runId}/rollback`, {});
      } catch (err) {
        showToast(`回退失败：${err.message}`);
        rollbackBtn.disabled = false;
        return;
      }
      try {
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminOptimizations()]);
        const current = await apiJson('/api/strategy/current');
        state.activeStrategy = current.strategy || current;
        refreshHeaderStatus();
        showToast(`定向决策 #${runId} 已回退`);
      } catch {
        showToast('回退已完成，刷新页面即可查看最新状态');
      }
      return;
    }

    if (evt.target.closest('.btn-admin-apply-proposal')) {
      const btn = evt.target.closest('.btn-admin-apply-proposal');
      btn.disabled = true;
      btn.textContent = '下发中…';
      try {
        const targetScope = run.targetScope;
        const res = await apiJson(`/api/admin/strategy/optimizations/${runId}/apply`, {});
        const affected = res.appliedResult?.affectedUserCount ?? res.affectedUserCount ?? 0;
        const scopeLabel = ADMIN_SCOPE_META[targetScope]?.label || targetScope;
        showToast(`提案 #${runId} 已按「${scopeLabel}」下发生效（已有账号 ${affected} 位变更）`);
        await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminOptimizations()]);
        const currentRes = await apiJson('/api/strategy/current');
        state.activeStrategy = currentRes.strategy || currentRes;
        refreshHeaderStatus();
      } catch (err) {
        showToast(`采纳下发失败：${err.message}`);
        btn.disabled = false;
        btn.textContent = '采纳并下发生效';
      }
    } else if (evt.target.closest('.btn-admin-reject-proposal')) {
      try {
        await apiJson(`/api/admin/strategy/optimizations/${runId}/reject`, {});
        showToast(`已驳回定向决策提案 #${runId}`);
        await loadAdminOptimizations();
      } catch (err) {
        showToast(`驳回提案失败：${err.message}`);
      }
    }
  });

  // 子页签 4：安全审计日志筛选与刷新
  document.getElementById('admin-audit-action-filter').addEventListener('change', (evt) => {
    state.admin.auditFilter.action = evt.target.value;
    loadAdminAuditLogs();
  });
  document.getElementById('admin-audit-status-filter').addEventListener('change', (evt) => {
    state.admin.auditFilter.status = evt.target.value;
    loadAdminAuditLogs();
  });
  let auditSearchTimer = null;
  document.getElementById('admin-audit-search').addEventListener('input', (evt) => {
    state.admin.auditFilter.search = evt.target.value;
    window.clearTimeout(auditSearchTimer);
    auditSearchTimer = window.setTimeout(() => loadAdminAuditLogs(), 200);
  });
  document.getElementById('btn-admin-audit-refresh').addEventListener('click', () => loadAdminAuditLogs());
  document.getElementById('btn-admin-audit-reset').addEventListener('click', () => {
    state.admin.auditFilter = { action: '', status: '', search: '' };
    document.getElementById('admin-audit-action-filter').value = '';
    document.getElementById('admin-audit-status-filter').value = '';
    document.getElementById('admin-audit-search').value = '';
    loadAdminAuditLogs();
  });
}

/**
 * 启动前端应用：恢复主题与侧栏折叠态、初始化 Tauri 无边框窗口控制、绑定全部六视图与抽屉交互并拉取 /api/meta。
 * @returns {Promise<void>}
 */
export async function initApp() {
  let savedTheme = 'light';
  let savedSidebarCollapsed = false;
  try {
    savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'light';
    savedSidebarCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    savedTheme = 'light';
    savedSidebarCollapsed = false;
  }
  document.documentElement.setAttribute('data-theme', savedTheme);
  document.getElementById('theme-toggle-label').textContent = savedTheme === 'dark' ? '宣纸' : '曜墨';
  const metaThemeEl = document.getElementById('meta-theme-color');
  if (metaThemeEl) metaThemeEl.setAttribute('content', savedTheme === 'dark' ? '#141311' : '#F4EFE6');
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
  bindAdminEvents();
  document.getElementById('btn-account-status').addEventListener('click', () => openAccountDrawer());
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
  document.getElementById('auth-password').addEventListener('input', (evt) => evaluatePasswordStrength(evt.target.value));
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
  document.getElementById('btn-account-export-data').addEventListener('click', handleExportAccountData);
  document.getElementById('btn-guest-export-data').addEventListener('click', handleExportAccountData);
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

  document.getElementById('btn-refresh-sessions').addEventListener('click', () => loadAccountSessions());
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
  document.getElementById('account-sync-ai-keys').addEventListener('change', (evt) => {
    state.storagePrefs = saveStoragePrefs({ syncAiKeys: evt.target.checked });
    scheduleAutoSync('sync-pref');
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
    state.connection.online = false;
    state.connection.serverHealthy = false;
    updateConnectionStatusUi();
    showToast('网络已断开，已自动切入本机暂存保护');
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
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    document.getElementById('theme-toggle-label').textContent = next === 'dark' ? '宣纸' : '曜墨';
    if (metaThemeEl) metaThemeEl.setAttribute('content', next === 'dark' ? '#141311' : '#F4EFE6');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // 隐私浏览模式下忽略持久化写入
    }
  });
  document.getElementById('active-chart-pill').addEventListener('click', () => switchView('workbench'));
  document.getElementById('btn-go-cast').addEventListener('click', () => switchView('cast'));
  document.getElementById('btn-recast').addEventListener('click', () => switchView('cast'));

  // 2. 起卦页：流派、场景示例芯片、占类、策略建议与起卦方式
  document.querySelectorAll('.school-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectSchool(btn.dataset.mode));
  });
  document.getElementById('example-scenarios').addEventListener('click', (evt) => {
    const chip = evt.target.closest('[data-scenario-q]');
    if (!chip) return;
    document.getElementById('question-input').value = chip.dataset.scenarioQ;
    const catId = chip.dataset.scenarioCat;
    if (catId && state.meta.categories.some((c) => c.id === catId)) {
      state.category = catId;
      document.querySelectorAll('.cat-chip').forEach((el) => el.classList.toggle('is-active', el.dataset.cat === catId));
      updateCastStrategyHint();
    }
    showToast(`已载入示例场景：${chip.textContent}`);
  });
  document.getElementById('category-grid').addEventListener('click', (evt) => {
    const chip = evt.target.closest('[data-cat]');
    if (!chip) return;
    state.category = chip.dataset.cat;
    document.querySelectorAll('.cat-chip').forEach((el) => el.classList.toggle('is-active', el === chip));
    updateCastStrategyHint();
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
      const blob = new Blob([htmlText], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `易道卷宗-${state.currentChart.hexagrams.ben.fullName}-${state.currentChart.chartId}.html`;
      link.click();
      URL.revokeObjectURL(url);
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

  // 4. 全局快捷键（Ctrl/Cmd+Enter 快捷起卦或发追问，Esc 关闭确认框/抽屉/浮窗）与验卦表单委托
  document.addEventListener('keydown', (evt) => {
    if (evt.key === 'Escape') {
      if (state.confirmModalOpen) closeConfirmDialog(false);
      else if (state.accountDrawerOpen) closeAccountDrawer();
      else if (state.aiDrawerOpen) closeAiDrawer();
      else closeRulePopover();
      return;
    }

    if ((evt.ctrlKey || evt.metaKey) && evt.key === 'Enter') {
      if (state.confirmModalOpen || state.aiDrawerOpen || state.accountDrawerOpen) return;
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
    const starBtn = evt.target.closest('.star-btn');
    if (starBtn) {
      const formBox = starBtn.closest('.verify-form-box');
      const val = Number(starBtn.dataset.starVal);
      formBox.dataset.starScore = String(val);
      formBox.querySelectorAll('.star-btn').forEach((s) => {
        s.classList.toggle('is-filled', Number(s.dataset.starVal) <= val);
      });
      return;
    }

    const tagChip = evt.target.closest('.tag-toggle-chip');
    if (tagChip) {
      tagChip.classList.toggle('is-selected');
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
    if (state.aiDrawerOpen || state.accountDrawerOpen) return;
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
    try {
      const fullList = await Promise.all(
        state.readings.map((r) => (
          isBrowserStorageMode()
            ? state.localClient.getReading(r.chartId)
            : apiJson(`/api/readings/${encodeURIComponent(r.chartId)}`)
        ))
      );
      const blob = new Blob([JSON.stringify(fullList.filter(Boolean), null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `易道卷宗-卦簿备份-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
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

  // 9. 策略演进中心优化提案、版本回滚与本机 Harness Skill 一键安装事件
  document.getElementById('btn-refresh-analytics').addEventListener('click', () => loadStrategyCenter());
  document.getElementById('btn-opt-propose').addEventListener('click', () => runStrategyOptimize(false));
  document.getElementById('btn-opt-apply').addEventListener('click', () => runStrategyOptimize(true));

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

  document.getElementById('optimization-runs-list').addEventListener('click', async (evt) => {
    if (evt.target.closest('.btn-open-feedback-ledger')) {
      switchView('ledger');
      return;
    }
    if (evt.target.closest('.btn-review-versions')) {
      switchStrategyTab('versions');
      document.querySelector('[data-strategy-tab="versions"]').focus();
      return;
    }
    const card = evt.target.closest('[data-run-id]');
    if (!card) return;
    const runId = Number(card.dataset.runId);
    if (evt.target.closest('.btn-apply-proposal')) {
      try {
        const res = isBrowserStorageMode()
          ? await state.localClient.applyLocalOptimization(runId)
          : await apiJson(`/api/strategy/optimizations/${runId}/apply`, {});
        const verNum = res.appliedStrategy?.version || res.strategy?.version || '';
        showToast(`提案 #${runId} 已采纳并激活为 v${verNum}`);
        await loadStrategyCenter();
        scheduleAutoSync('strategy-apply');
      } catch (err) {
        showToast(`采纳提案失败：${err.message}`);
      }
    } else if (evt.target.closest('.btn-reject-proposal')) {
      try {
        if (isBrowserStorageMode()) await state.localClient.rejectLocalOptimization(runId);
        else await apiJson(`/api/strategy/optimizations/${runId}/reject`, {});
        showToast(`已驳回提案 #${runId}`);
        await loadStrategyCenter();
        scheduleAutoSync('strategy-reject');
      } catch (err) {
        showToast(`驳回提案失败：${err.message}`);
      }
    }
  });

  document.getElementById('strategy-versions-list').addEventListener('click', async (evt) => {
    const item = evt.target.closest('[data-version-id]');
    if (!item || !evt.target.closest('.btn-rollback-version')) return;
    const verId = Number(item.dataset.versionId);
    const verObj = state.strategyVersions.find((v) => Number(v.id) === verId);
    const confirmed = await openConfirmDialog({
      title: '确认回滚并激活策略版本',
      message: `确定要将当前生效策略切换为「v${verObj?.version || verId} · ${verObj?.name || '历史策略'}」吗？`,
      detail: verObj?.changeSummary ? `版本摘要：${verObj.changeSummary}。历史卦录快照不受影响。` : '所有历史卦录将永久保留各自排盘时的策略快照。',
      confirmText: '确认回滚激活',
      danger: false
    });
    if (!confirmed) return;
    try {
      const res = isBrowserStorageMode()
        ? { strategy: await state.localClient.activateStrategyVersion(verId) }
        : await apiJson(`/api/strategy/versions/${verId}/activate`, {});
      showToast(`已回滚并激活策略 v${res.strategy?.version || verId}`);
      await loadStrategyCenter();
      scheduleAutoSync('strategy-rollback');
    } catch (err) {
      showToast(`回滚失败：${err.message}`);
    }
  });

  // 10. 初始化视觉状态、PWA Service Worker 注册与元数据加载（服务端不可达时自动无感切入离线 IndexedDB 模式）
  renderCoinTray(['待', '待', '待'], false);
  selectSchool('liuyao');
  updateCalendarSummary();
  renderModernAiControls();

  if ('serviceWorker' in navigator && /^https?:$/i.test(window.location.protocol) && window.location.hostname !== 'appassets.androidplatform.net') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  try {
    let meta;
    try {
      meta = await apiJson('/api/meta');
      if (!meta?.runtimeMode || !Array.isArray(meta.hexagramsSummary)) throw new Error('不是易道卷宗服务');
      state.backendAvailable = true;
      state.runtimeMode = meta.runtimeMode;
      state.cloudServerUrl = normalizeServerUrl(meta.cloudServerUrl || '');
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
    } catch {
      state.backendAvailable = false;
      state.runtimeMode = 'offline';
      state.supportsLocalHarnessInstall = false;
      meta = await getOfflineMeta();
      try {
        const cfgRes = await fetch('./app-config.json', { cache: 'no-store' });
        if (cfgRes.ok) {
          const appCfg = await cfgRes.json();
          state.cloudServerUrl = normalizeServerUrl(appCfg?.cloudServerUrl || '');
        }
      } catch {
        state.cloudServerUrl = '';
      }
      if (!state.cloudServerUrl && state.storagePrefs.token && state.storagePrefs.accountServer !== window.location.origin) {
        state.cloudServerUrl = state.storagePrefs.accountServer;
      }
    }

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

    if (state.activeStrategy) {
      const cs = state.activeStrategy.config?.castingStrategy;
      if (cs && !state.userTouchedCalendar) {
        document.getElementById('cal-use-tst').checked = Boolean(cs.defaultUseTrueSolarTime);
        const targetRadio = document.querySelector(`input[name="dayBoundary"][value="${cs.defaultDayBoundary || 'zi_23'}"]`);
        if (targetRadio) targetRadio.checked = true;
        updateCalendarSummary();
      }
    }

    const categories = state.meta.categories || [];
    if (categories.length && !categories.some((c) => c.id === state.category)) {
      state.category = categories[0].id;
    }
    document.getElementById('category-grid').innerHTML = categories
      .map((c) => `<button type="button" class="cat-chip${c.id === state.category ? ' is-active' : ''}" data-cat="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button>`)
      .join('');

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

    // URL 邀请码自动接管（?invite=CODE 或 hash）：未登录时自动打开登录抽屉并切至注册态预检邀请码
    const urlInvite = parseUrlInviteCode();
    if (urlInvite && !getActiveUser()) {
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
