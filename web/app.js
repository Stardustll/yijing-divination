/**
 * @fileoverview 易道卷宗 Web 前端主控模块（原生 ES Modules，零外部构建与 CDN 依赖）。
 * 覆盖五大核心视图：诚心起卦舞台、左盘右断与 AI 宗师直解工作台、六十四卦典籍藏经阁、SQLite 卦簿与验卦复盘、策略演进中心。
 */

import {
  lookupRuleDoc,
  renderBronzeCoinSvg,
  renderHexagramSvg,
  renderInlineYaoSvg
} from './hexagram-svg.js';

const LEGACY_LEDGER_STORAGE_KEY = 'yijing_divination_ledger_v1';
const THEME_STORAGE_KEY = 'yijing_divination_theme_v1';

const SCHOOL_CONFIG = {
  liuyao: {
    name: '京房纳甲六爻',
    shortName: '六爻纳甲',
    methods: [
      { id: 'coins', label: '三钱摇卦' },
      { id: 'dayan', label: '大衍筮法' },
      { id: 'manual', label: '手动录爻' }
    ],
    boundary: '流派边界：严格遵从《卜筮正宗》装卦与《增删卜易》断法，以月建日辰、用神原忌仇、飞伏空破与动变生克为主线，绝不降维混入梅花体用或伪科学打分。'
  },
  meihua: {
    name: '梅花易数',
    shortName: '梅花易数',
    methods: [
      { id: 'time', label: '时间起卦' },
      { id: 'numbers', label: '报数起卦' },
      { id: 'text', label: '汉字起卦' }
    ],
    boundary: '流派边界：严格遵从邵雍《梅花易数》体系，以先天八卦数起卦、动静定体用、观本互变三段生克与四季卦气类象（纯乾纯坤依古例互其变卦），绝不混入六爻六亲、六神、世应或旬空。'
  },
  zhouyi: {
    name: '周易古筮',
    shortName: '周易古筮',
    methods: [
      { id: 'dayan', label: '大衍筮法' },
      { id: 'coins', label: '三钱摇卦' },
      { id: 'manual', label: '手动录爻' }
    ],
    boundary: '流派边界：严格遵从《周易》本经十翼与朱熹《易学启蒙》0~6 爻变占七法（含三爻变前十卦主贞、后十卦主悔，六爻变乾用九坤用六），重在观象玩辞、直读经传原义。'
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

const FALLBACK_PROVIDER_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
  { id: 'qwen', label: '通义千问', provider: 'qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus' },
  { id: 'zhipu', label: '智谱 GLM', provider: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4-plus' },
  { id: 'kimi', label: 'Kimi', provider: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-8k' },
  { id: 'ollama', label: 'Ollama 本地', provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen2.5:14b' },
  { id: 'anthropic', label: 'Anthropic Claude', provider: 'anthropic', baseUrl: 'https://api.anthropic.com', defaultModel: 'claude-3-5-sonnet-20241022' },
  { id: 'gemini', label: 'Google Gemini', provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-2.0-flash' },
  { id: 'custom', label: '自定义兼容', provider: 'custom', baseUrl: 'http://127.0.0.1:8000/v1', defaultModel: 'custom-model' }
];

const state = {
  meta: {
    categories: [],
    trigrams: [],
    hexagramsSummary: [],
    classics: [],
    feedbackTags: DEFAULT_FEEDBACK_TAGS,
    providerPresets: FALLBACK_PROVIDER_PRESETS,
    immutableLaws: []
  },
  aiStatus: {
    configured: false,
    provider: '',
    model: '',
    name: ''
  },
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
  legacyDismissed: false
};

/**
 * 转义 HTML 特殊字符，防止动态文本或 AI 输出渲染破坏页面结构。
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
 * 将 AI 输出的 Markdown 文本经严格 HTML 转义后渲染为安全的结构化排版 HTML。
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
    const trimmed = lines[i].trim();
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
 * 发起 JSON HTTP 请求并统一解析业务错误响应。
 * @param {string} url - 接口相对路径。
 * @param {object} [payload] - 若提供则序列化为 JSON 请求体。
 * @param {string} [method] - 显式 HTTP 方法（缺省时无 body 为 GET，有 body 为 POST）。
 * @returns {Promise<any>} 解析后的 JSON 响应对象。
 */
export async function apiJson(url, payload, method) {
  const httpMethod = method || (payload === undefined ? 'GET' : 'POST');
  const headers = { Accept: 'application/json' };
  const options = { method: httpMethod, headers };
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(payload);
  }
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}

/**
 * 在目标规则徽章附近弹出古籍原典注释卡片（优先使用排盘引擎原典注释，缺省回退内置典籍词典）。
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
 * 同步顶栏 AI 模型状态徽章、当前策略版本徽章与起卦页策略推荐条。
 * @returns {void}
 */
export function refreshHeaderStatus() {
  const ai = state.aiStatus || {};
  const dot = document.getElementById('masthead-ai-dot');
  const aiLabel = document.getElementById('masthead-ai-label');
  const stratBadge = document.getElementById('masthead-strategy-badge');
  const sectionBadge = document.getElementById('ai-section-status-badge');

  dot.classList.toggle('is-online', Boolean(ai.configured));
  aiLabel.textContent = ai.configured && ai.model ? `AI: ${ai.model}` : 'AI: 未配置';
  const ver = state.activeStrategy?.version || 1;
  stratBadge.textContent = `策略 v${ver}`;

  if (sectionBadge) {
    sectionBadge.textContent = ai.configured
      ? `已激活：${ai.name || ai.provider} · ${ai.model}`
      : '当前未激活外部模型（可配置或使用本地策略推演）';
  }

  updateCastStrategyHint();
  if (state.currentChart) renderAiReadingPanel();
}

/**
 * 根据当前激活策略中的分类推荐流派，在「诚心起卦」页渲染非强制的策略建议条。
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
    hintEl.innerHTML = `<span><strong>策略建议（v${ver}）：</strong>历史验卦显示「${escapeHtml(catLabel)}」优先契合<strong>${escapeHtml(schoolName)}</strong>（当前已匹配）。</span>`;
  } else {
    hintEl.innerHTML =
      `<span><strong>策略建议（v${ver}）：</strong>基于本地验卦校准，「${escapeHtml(catLabel)}」更推荐选用<strong>${escapeHtml(schoolName)}</strong>。</span>`
      + `<button type="button" class="btn-outline" data-apply-rec-mode="${escapeHtml(recommendedMode)}">一键切换至${escapeHtml(SCHOOL_CONFIG[recommendedMode].shortName)}</button>`;
  }
}

/**
 * 切换主功能视图页签并按需拉取 SQLite 卦簿或策略演进中心最新数据。
 * @param {'cast'|'workbench'|'library'|'ledger'|'strategy'} viewId - 目标视图标识。
 * @param {string} [scrollTargetId] - 可选的视图内滚动定位元素 ID。
 * @returns {void}
 */
export function switchView(viewId, scrollTargetId) {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    const active = btn.dataset.view === viewId;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.view-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.id === `view-${viewId}`);
  });
  closeRulePopover();

  if (viewId === 'ledger') {
    checkLegacyLocalLedger();
    loadLedgerReadings();
  } else if (viewId === 'strategy') {
    loadStrategyCenter();
  }

  if (scrollTargetId) {
    window.requestAnimationFrame(() => {
      const target = document.getElementById(scrollTargetId);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

/**
 * 刷新历法折叠栏标题摘要，让用户无需展开即可核对当前历法口径。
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
 * 同步渲染逐爻起卦（三钱/大衍）的按钮文案、记录列表与状态提示。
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
    coinBtn.textContent = '六爻已全（请点击右侧排盘）';
    coinProgress.textContent = '六爻俱备，可立即排盘解卦';
  } else {
    coinBtn.disabled = false;
    coinBtn.textContent = `逐爻亲摇（第 ${nextPos} 爻 · ${LINE_NAMES_ZH[count]}）`;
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
    dayanBtn.textContent = '十八变已成（请点击右侧排盘）';
    dayanProgress.textContent = '十有八变功成，六爻已定';
  } else {
    dayanBtn.disabled = false;
    dayanBtn.textContent = `分策三变（第 ${nextPos} 爻 · ${LINE_NAMES_ZH[count]}）`;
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
 * 渲染右侧「即时卦画」预览面板，支持逐爻起卦进度与手动录爻即时同步。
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
      size: 'lg',
      showLabels: true,
      interactive: false
    }) + '<p class="box-hint" style="margin:10px 0 0;text-align:center;">梅花易数依先天八卦数直成上下卦与动爻，点击左侧按钮即刻排盘。</p>';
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
 * 渲染三枚古铜钱并按需触发翻转动画。
 * @param {string[]} faces - 长度 3 的正反面数组（'背'|'字'|'待'）。
 * @param {boolean} animate - 是否播放翻转动画。
 * @returns {void}
 */
export function renderCoinTray(faces, animate) {
  document.getElementById('coin-tray').innerHTML = faces
    .map((face, idx) => (
      `<div class="coin-item">`
      + `<div class="coin-svg-wrap${animate ? ' is-tossing' : ''}" style="animation-delay:${idx * 70}ms">${renderBronzeCoinSvg(face)}</div>`
      + `<span class="coin-caption">${face === '待' ? `第 ${idx + 1} 钱` : face === '背' ? '背（阳 · 三）' : '字（阴 · 二）'}</span>`
      + `</div>`
    ))
    .join('');
}

/**
 * 调用后端 POST /api/cast-step 执行单爻三钱投掷或大衍三变推演。
 * @param {'coins'|'dayan'} method - 单步起卦法。
 * @returns {Promise<void>}
 */
export async function handleStepCast(method) {
  if (state.stepLines.length >= 6) return;
  const linePosition = state.stepLines.length + 1;

  try {
    const step = await apiJson('/api/cast-step', { method, linePosition });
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
          + `<div>挂${ch.hang}揲四归奇（左余${ch.remLeft}右余${ch.remRight}）：去 ${ch.removed}，余 ${ch.remaining} 策</div>`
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
 * 渲染手动录爻 6 行控件（视觉自上而下，数据严格索引 0=初爻 到 5=上爻，带防录反回显）。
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
    const tag = idx === 5 ? '（最顶）' : idx === 0 ? '（最底）' : '';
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
 * 提交起卦与排盘请求（POST /api/divine），自动持久化入 SQLite 并切换至「排盘解卦」工作台。
 * @param {object} [extra] - 附加请求参数（如 method、lines）。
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
    const chart = await apiJson('/api/divine', body);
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
    showToast(`已排定原盘并存入 SQLite：${chart.hexagrams.ben.fullName}${bianSuffix}`);
  } catch (err) {
    showToast(`排盘失败：${err.message}`);
  }
}

/**
 * 渲染完整「排盘解卦」工作台（顶部时空横幅 + 左盘三卦与专派盘面 + 右断结论/AI直解/诊断/原典/快捷验卦 + 双向高亮绑定）。
 * @param {object} chart - 后端 /api/divine 或 /api/readings/:chartId 返回的完整盘面对象。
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

  document.getElementById('spacetime-banner').innerHTML =
    `<div class="banner-top">`
    + `<div class="banner-question-wrap">`
    + `<div class="banner-tags">`
    + `<span class="school-pill">${escapeHtml(schoolCfg.name)}</span>`
    + `<span class="cat-pill">占类：${escapeHtml(catName)}</span>`
    + `<span class="cat-pill">起卦：${escapeHtml(chart.casting.methodName)}</span>`
    + `<span class="strategy-mini-badge">v${escapeHtml(stratInfo.version)} · ${escapeHtml(stratInfo.name)}</span>`
    + `</div>`
    + `<h2 class="banner-question">${escapeHtml(chart.question)}</h2>`
    + `</div>`
    + `<div class="chart-seal-box">`
    + `<span class="mini-seal">原盘<br>锁定</span>`
    + `<div><div class="box-hint">一事不二占编号</div><div class="chart-id-code">${escapeHtml(chart.chartId)}</div></div>`
    + `</div>`
    + `</div>`
    + `<div class="ganzhi-strip">`
    + `<div class="gz-pillars">`
    + `<span class="gz-pillar">${escapeHtml(cal.pillars.year.ganzhi)}年</span>`
    + `<span class="gz-pillar">${escapeHtml(cal.pillars.month.ganzhi)}月</span>`
    + `<span class="gz-pillar">${escapeHtml(cal.pillars.day.ganzhi)}日</span>`
    + `<span class="gz-pillar">${escapeHtml(cal.pillars.hour.ganzhi)}时</span>`
    + `</div>`
    + `<span class="gz-meta-item">公历：<strong>${escapeHtml(cal.civilTime.formatted)}</strong></span>`
    + (cal.trueSolar.enabled ? `<span class="gz-meta-item">真太阳时：<strong>${escapeHtml(cal.trueSolar.formatted)}</strong>（${cal.trueSolar.longitude}°E · 均时差 ${cal.trueSolar.equationOfTimeMinutes}分）</span>` : '')
    + `<span class="gz-meta-item">农历：<strong>${escapeHtml(lunarStr)}</strong></span>`
    + `<span class="gz-meta-item">节气/月建：<strong>${escapeHtml(cal.solarTerm.current)} · ${escapeHtml(cal.monthBranch)}月</strong></span>`
    + (chart.mode === 'liuyao'
      ? `<span class="gz-meta-item">旬空：<button type="button" class="rule-tag tone-warn" data-rule="旬空">${escapeHtml(xunkongStr)}空（${escapeHtml(cal.xun)}）</button></span>`
        + `<span class="gz-meta-item">月破：<button type="button" class="rule-tag tone-danger" data-rule="月破">${escapeHtml(cal.yuepo)}</button></span>`
      : '')
    + `</div>`;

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
      specialBadges.push('<button type="button" class="rule-tag tone-ochre" data-rule="乾坤无互">乾坤无互·互其变卦</button>');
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
      + (specialBadges.length ? `<div style="margin-top:6px;display:flex;gap:4px;flex-wrap:wrap;justify-content:center;">${specialBadges.join('')}</div>` : '')
      + `</div>`;
  };

  document.getElementById('hexagram-triad-panel').innerHTML =
    `<div class="box-header">`
    + `<h2 class="box-title">本 · 互 · 变 卦象图谱</h2>`
    + `<span class="box-hint">悬停或点击爻画可与右侧断语双向高亮</span>`
    + `</div>`
    + `<div class="triad-row">`
    + buildHexCard('本卦（主象）', hex.ben, { primary: true, useLineValues: true })
    + buildHexCard('互卦（中程）', hex.hu, { huSpecial: Boolean(hex.huFromChanged) })
    + buildHexCard('变卦（之卦）', hasBian ? hex.bian : null)
    + `</div>`
    + (hex.huNote ? `<p class="boundary-note" style="margin-top:10px;">${escapeHtml(hex.huNote)}</p>` : '')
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
 * 渲染工作台右侧「AI 宗师直解 · 一事不二占同盘追问」面板及历史对话。
 * @returns {void}
 */
export function renderAiReadingPanel() {
  if (!state.currentChart) return;
  const chart = state.currentChart;
  const strat = chart.strategy || state.activeStrategy || { version: 1, name: '正统基线策略' };
  const ai = state.aiStatus || {};

  const badgesEl = document.getElementById('ai-reading-badges');
  badgesEl.innerHTML =
    `<span class="strategy-mini-badge">v${escapeHtml(strat.version || 1)} · ${escapeHtml(strat.name || '基线策略')}</span>`
    + (ai.configured
      ? `<span class="rule-tag tone-good">AI 模型：${escapeHtml(ai.model || ai.provider)}</span>`
      : `<span class="rule-tag tone-warn">外部 AI 未配置（可使用本地策略推演或先配置模型）</span>`);

  const btnInterpret = document.getElementById('btn-ai-interpret');
  const btnLocal = document.getElementById('btn-ai-local-fallback');
  const btnFollowup = document.getElementById('btn-ai-followup');
  const btnConfig = document.getElementById('btn-ai-goto-config');
  const btnCopyPrompt = document.getElementById('btn-ai-copy-prompt');

  btnInterpret.disabled = state.aiStreaming;
  btnLocal.disabled = state.aiStreaming;
  btnFollowup.disabled = state.aiStreaming;
  btnInterpret.textContent = state.aiStreaming
    ? 'AI 正在流式推演中……'
    : state.currentInterpretations.length ? '重新 AI 深度解卦' : 'AI 深度解卦';
  btnConfig.classList.toggle('is-hidden', Boolean(ai.configured));
  btnCopyPrompt.classList.toggle('is-hidden', Boolean(ai.configured));

  const threadEl = document.getElementById('ai-chat-thread');
  if (!state.currentInterpretations.length) {
    threadEl.innerHTML =
      `<div class="ai-empty-hint">`
      + `尚未生成 AI 深度解卦。点击上方<strong>「AI 深度解卦」</strong>将基于本盘确定性排盘数据与当前激活策略（v${escapeHtml(strat.version || 1)}）直出结构化研判；`
      + `所有问答均永久保存于 SQLite，重开此卦自动还原全部对话。`
      + `</div>`;
    return;
  }

  threadEl.innerHTML = state.currentInterpretations.map((msg) => {
    const isUser = msg.role === 'user';
    const timeStr = msg.createdAt ? String(msg.createdAt).slice(0, 19).replace('T', ' ') : '';
    const modelLabel = isUser
      ? '同盘追问（一事不二占）'
      : `AI 宗师直解 · ${msg.model || msg.providerName || '策略引擎'}${msg.strategyVersionId ? ` · 策略#${msg.strategyVersionId}` : ''}`;
    return `<article class="ai-msg-card ${isUser ? 'is-user' : 'is-assistant'}">`
      + `<div class="ai-msg-meta">`
      + `<span class="ai-msg-role">${escapeHtml(modelLabel)}</span>`
      + `<span>${escapeHtml(timeStr)}</span>`
      + `</div>`
      + (isUser
        ? `<div>${escapeHtml(msg.content)}</div>`
        : `<div class="md-body">${renderSafeMarkdown(msg.content)}</div>`)
      + `</article>`;
  }).join('');
}

/**
 * 调用 POST /api/ai/interpret 执行流式（SSE）或本地兜底 AI 深度解卦与同盘追问，并同步持久化对话记录。
 * @param {object} [options] - 解卦选项。
 * @param {string} [options.followUpQuestion] - 同盘追问内容。
 * @param {boolean} [options.allowLocalFallback=false] - 无外部 AI 时是否允许本地策略规则深度推演。
 * @returns {Promise<void>}
 */
export async function runAiInterpretation({ followUpQuestion = '', allowLocalFallback = false } = {}) {
  if (!state.currentChart || state.aiStreaming) return;
  const chart = state.currentChart;
  const trimmedQ = followUpQuestion.trim();

  state.aiStreaming = true;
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
    `<div class="ai-msg-meta"><span class="ai-msg-role" id="ai-stream-role">AI 宗师直解 · 连接推演中……</span><span id="ai-stream-status">SSE 流式接收</span></div>`
    + `<div class="md-body" id="ai-stream-body"><span class="ai-streaming-cursor"></span></div>`;
  threadEl.appendChild(streamCard);
  threadEl.scrollTop = threadEl.scrollHeight;

  const streamRoleEl = streamCard.querySelector('#ai-stream-role');
  const streamStatusEl = streamCard.querySelector('#ai-stream-status');
  const streamBodyEl = streamCard.querySelector('#ai-stream-body');

  try {
    const res = await fetch('/api/ai/interpret', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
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
      const errJson = await res.json();
      throw new Error(errJson.error || `AI 解卦失败（HTTP ${res.status}）`);
    }

    if (contentType.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let accumulated = '';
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
              const modelName = payload.aiStatus?.model || payload.aiStatus?.provider || payload.model || payload.provider || (allowLocalFallback ? '本地策略规则引擎' : 'AI 模型');
              const verNum = payload.strategy?.version ?? (typeof payload.strategyVersion === 'object' ? payload.strategyVersion?.version : payload.strategyVersion);
              const sv = verNum ? ` · 策略 v${verNum}` : '';
              streamRoleEl.textContent = `AI 宗师直解 · ${modelName}${sv}`;
              streamStatusEl.textContent = (payload.usedFallback || payload.aiStatus?.isLocalRule || (!payload.aiStatus?.configured && allowLocalFallback)) ? '本地策略规则推演' : '流式推演中';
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
      showToast(donePayload?.usedFallback ? '已完成本地策略规则深度推演并存入 SQLite' : 'AI 深度解卦已完成并存入 SQLite');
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
      showToast(data.usedFallback ? '已完成本地策略规则深度推演' : 'AI 深度解卦已完成');
    }

    if (trimmedQ) document.getElementById('ai-followup-input').value = '';
  } catch (err) {
    streamCard.remove();
    showToast(`解卦提示：${err.message}`);
  } finally {
    state.aiStreaming = false;
    renderAiReadingPanel();
  }
}

/**
 * 构建结构化验卦反馈表单 HTML（复用于工作台快捷验卦卡与 SQLite 卦簿卡片）。
 * @param {string} chartId - 对应卦盘唯一编号。
 * @param {object|null} verification - 已有验卦反馈对象。
 * @returns {string} 验卦表单 HTML 字符串。
 */
export function buildVerifyFormHtml(chartId, verification) {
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

  return `<div class="verify-form-box" data-verify-chart="${escapeHtml(chartId)}" data-star-score="${score}">`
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
    + `<textarea class="textarea-input verify-textarea vf-notes" placeholder="例：用神判断准确，但忽视了日破与旬空，应期推迟了半月">${escapeHtml(v.userNotes || '')}</textarea>`
    + `</div>`
    + `</div>`
    + `<div class="verify-submit-row">`
    + `<span class="box-hint">${v.updatedAt ? `上次保存：${escapeHtml(String(v.updatedAt).slice(0, 19).replace('T', ' '))}` : '提交后立即写入 SQLite 并更新验卦统计'}</span>`
    + `<button type="button" class="btn-primary-sm btn-save-verify">保存验卦反馈</button>`
    + `</div>`
    + `<div class="vf-suggest-slot"></div>`
    + `</div>`;
}

/**
 * 渲染排盘工作台底部的「快捷验卦反馈」折叠卡。
 * @returns {void}
 */
export function renderQuickVerifyPanel() {
  if (!state.currentChart) return;
  const v = state.currentVerification;
  const outcome = v?.outcome || 'pending';
  const badge = document.getElementById('quick-verify-badge');
  badge.className = `verify-status-pill is-${outcome}`;
  badge.textContent = v?.accuracyScore
    ? `${OUTCOME_LABELS[outcome] || outcome} · ${v.accuracyScore}★`
    : (OUTCOME_LABELS[outcome] || '待验证');

  document.getElementById('quick-verify-body').innerHTML = buildVerifyFormHtml(state.currentChart.chartId, v);
}

/**
 * 收集结构化验卦表单字段并调用 PUT /api/readings/:chartId/verify 保存至 SQLite。
 * @param {HTMLElement} formBox - `.verify-form-box` 容器节点。
 * @param {string} chartId - 对应卦盘唯一编号。
 * @returns {Promise<void>}
 */
export async function submitVerificationForm(formBox, chartId) {
  const outcome = formBox.querySelector('.vf-outcome').value;
  const accuracyScore = Number(formBox.dataset.starScore) || null;
  const timingMatch = formBox.querySelector('.vf-timing').value;
  const feedbackTags = [...formBox.querySelectorAll('.tag-toggle-chip.is-selected')].map((el) => el.dataset.feedbackTag);
  const actualEvent = formBox.querySelector('.vf-actual').value.trim();
  const userNotes = formBox.querySelector('.vf-notes').value.trim();

  try {
    const res = await apiJson(
      `/api/readings/${encodeURIComponent(chartId)}/verify`,
      { outcome, accuracyScore, timingMatch, feedbackTags, actualEvent, userNotes },
      'PUT'
    );
    const savedV = res.verification || { outcome, accuracyScore, timingMatch, feedbackTags, actualEvent, userNotes };
    const badgeClass = `verify-status-pill is-${savedV.outcome || 'pending'}`;
    const badgeText = savedV.accuracyScore
      ? `${OUTCOME_LABELS[savedV.outcome] || savedV.outcome} · ${savedV.accuracyScore}★`
      : (OUTCOME_LABELS[savedV.outcome] || '待验证');

    if (state.currentChart && state.currentChart.chartId === chartId) {
      state.currentVerification = savedV;
      const badge = document.getElementById('quick-verify-badge');
      badge.className = badgeClass;
      badge.textContent = badgeText;
    }

    const parentCard = formBox.closest('.ledger-card');
    if (parentCard) {
      const cardBadge = parentCard.querySelector('.ledger-meta-row .verify-status-pill');
      if (cardBadge) {
        cardBadge.className = badgeClass;
        cardBadge.textContent = badgeText;
      }
    }

    const suggestSlot = formBox.querySelector('.vf-suggest-slot');
    if (res.suggestOptimize) {
      suggestSlot.innerHTML =
        `<div class="suggest-optimize-banner">`
        + `<span>已积累足够有效验卦反馈信号，建议前往「策略演进」运行 AI 针对性校准优化。</span>`
        + `<button type="button" class="btn-primary-sm btn-jump-optimize">前往策略演进优化</button>`
        + `</div>`;
    } else {
      suggestSlot.innerHTML = '';
    }
    showToast('验卦反馈已持久化写入 SQLite');
  } catch (err) {
    showToast(`保存验卦失败：${err.message}`);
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
        + `<div style="font-size:0.72rem;color:var(--ink-muted);margin-top:2px;">${escapeHtml(fuObj.relationToFei)}</div>`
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
    `<div class="box-header">`
    + `<h2 class="box-title">京房纳甲排盘表（自上爻至初爻）</h2>`
    + `<span class="box-hint">悬停或点击规则徽章查阅《增删卜易》原典</span>`
    + `</div>`
    + `<div class="najia-table-wrap"><table class="najia-table">`
    + `<thead><tr><th>六神</th><th>伏神</th><th>本卦 · 六亲干支世应</th><th>卦画</th><th>变卦 · 动变关系</th><th>月日旺衰 · 空破长生</th></tr></thead>`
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
    `<div class="box-header">`
    + `<h2 class="box-title">六爻总断与证据链</h2>`
    + `<span class="box-hint">悬停/点击推理条高亮左侧对应爻位</span>`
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
    `<div class="box-header"><h2 class="box-title">用神四神诊断与应期推演</h2><span class="box-hint">依《增删卜易》《黄金策》</span></div>`
    + `<p style="margin:0 0 10px;font-size:0.85rem;color:var(--ink-secondary);">${escapeHtml(ys.shiYingText)}</p>`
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
 * 渲染梅花易数专属左侧体用生克图谱与右侧三段演变/应期区（严禁混入六爻概念）。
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
    + `<div class="trigram-card-head"><strong>${roleName}：${escapeHtml(tri.name)}卦（${escapeHtml(tri.nature)} · 五行${escapeHtml(tri.element)}）</strong><span class="trigram-big-sym">${escapeHtml(tri.symbol)}</span></div>`
    + `<div class="box-hint">先天数 ${tri.xiantianNumber} · 后天方位 ${escapeHtml(tri.directionHoutian)} · 当令卦气：${escapeHtml(strengthText)}</div>`
    + `</div>`
  );

  const flowHtml = stagesArr.map((st) => {
    const toneClass = st.tone === 'good' ? 'tone-good' : st.tone === 'danger' ? 'tone-danger' : st.tone === 'warn' ? 'tone-warn' : 'tone-info';
    return `<div class="stage-relation-card">`
      + `<div class="stage-relation-title">${escapeHtml(st.label)} · ${escapeHtml(st.hexagram)}</div>`
      + `<button type="button" class="rule-tag ${toneClass}" data-rule="体用生克">${escapeHtml(st.relation)} · ${escapeHtml(st.level)}</button>`
      + `<div style="font-size:0.8rem;color:var(--ink-secondary);margin-top:4px;">对卦「${escapeHtml(st.targetTrigram)}·${escapeHtml(st.targetElement)}」：${escapeHtml(st.meaning)}</div>`
      + `</div>`;
  }).join('');

  const leixiangItems = [
    { label: `体卦万物类象 · ${ti.name}(${ti.nature})`, t: ti },
    { label: `本用万物类象 · ${yong.name}(${yong.nature})`, t: yong }
  ].map(({ label, t }) => (
    `<div class="leixiang-item">`
    + `<strong>${escapeHtml(label)}</strong>`
    + `<div style="margin-top:4px;">性情：${escapeHtml(t.personality.slice(0, 4).join('、'))}</div>`
    + `<div>人物/身体：${escapeHtml(t.family)} · ${escapeHtml(t.body.slice(0, 4).join('、'))}</div>`
    + `<div>物象/色泽：${escapeHtml(t.objects.slice(0, 4).join('、'))} · ${escapeHtml(t.colors.slice(0, 3).join('、'))}</div>`
    + `</div>`
  )).join('');

  document.getElementById('school-chart-panel').innerHTML =
    `<div class="box-header"><h2 class="box-title">梅花易数 · 体用生克与万物类象图谱</h2><span class="box-hint">${mh.tiPosition === 'upper' ? '上体下用' : '下体上用'} · 动爻：${LINE_NAMES_ZH[mh.movingLine - 1]}</span></div>`
    + `<div class="meihua-tiyong-grid">`
    + renderTrigramSummary(ti, '体卦（静·主体）', mh.seasonalQi.tiStrength, 'is-ti')
    + renderTrigramSummary(yong, '本用（动·事应）', mh.seasonalQi.benYongStrength, 'is-yong')
    + `</div>`
    + `<div class="meihua-flow">${flowHtml}</div>`
    + `<div class="leixiang-grid">${leixiangItems}</div>`;

  const appliedGuidelinesHtml = Array.isArray(diag.appliedGuidelines) && diag.appliedGuidelines.length
    ? `<div class="boundary-note" style="margin-top:10px;"><strong>本次生效策略经验准则：</strong>${diag.appliedGuidelines.map((g) => escapeHtml(typeof g === 'string' ? g : g.rule)).join('；')}</div>`
    : '';

  document.getElementById('verdict-panel').innerHTML =
    `<div class="box-header"><h2 class="box-title">梅花体用总断与推理链</h2><span class="box-hint">悬停/点击联动左侧卦画</span></div>`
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
    `<div class="box-header"><h2 class="box-title">四季卦气与克应数理</h2><span class="box-hint">${escapeHtml(mh.seasonalQi.monthBranch)}月 · ${escapeHtml(mh.seasonalQi.season)}令</span></div>`
    + `<p style="margin:0 0 10px;font-size:0.86rem;">${escapeHtml(mh.seasonalQi.note)}</p>`
    + (mh.externalOmen ? `<div class="boundary-note" style="margin:0 0 12px;"><strong>外应录记：</strong>${escapeHtml(mh.externalOmen)}（${escapeHtml(mh.externalOmenNote)}）</div>` : '')
    + `<div class="timing-box"><h4>先天数应期参考（本卦数和 ${yq.baseXiantianSum} · 含动爻全和 ${yq.fullXiantianSum}）</h4>`
    + `<p style="margin:0 0 6px;">${escapeHtml(yq.elementTiming)}</p>`
    + `<ul class="timing-list">`
    + paces.map((p) => `<li><strong>${escapeHtml(p.label)} → ${p.value}</strong>：${escapeHtml(p.note)}</li>`).join('')
    + `<li>${escapeHtml(yq.unitNote)}</li>`
    + `</ul></div>`;
}

/**
 * 渲染周易古筮（朱熹《易学启蒙》0~6 爻变占七法）专属导航与解卦区。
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
    `<div class="box-header"><h2 class="box-title">朱熹《易学启蒙》变占导航</h2><button type="button" class="rule-tag tone-info" data-rule="朱熹变占" data-classic-note="${escapeHtml(`《易学启蒙·考变占》：${zy.ruleQuote}`)}">变占七法原典</button></div>`
    + `<div class="zhuxi-card">`
    + `<h3 class="zhuxi-rule-title">动爻数：${zy.movingCount} 爻 · ${escapeHtml(zy.ruleName)}</h3>`
    + `<p style="margin:0 0 6px;font-size:0.86rem;color:var(--ink-secondary);">${escapeHtml(zy.ruleExplanation)}</p>`
    + `<blockquote class="maxim-quote" style="margin-top:6px;">${escapeHtml(zy.ruleQuote)}<span class="maxim-source">—— 朱熹《易学启蒙·考变占第四》</span></blockquote>`
    + `<div class="zhuxi-target-list">`
    + zy.primaryTexts.map((it) => renderTarget(it, true)).join('')
    + zy.secondaryTexts.map((it) => renderTarget(it, false)).join('')
    + `</div></div>`;

  const appliedGuidelinesHtml = Array.isArray(diag.appliedGuidelines) && diag.appliedGuidelines.length
    ? `<div class="boundary-note" style="margin-top:10px;"><strong>本次生效策略经验准则：</strong>${diag.appliedGuidelines.map((g) => escapeHtml(typeof g === 'string' ? g : g.rule)).join('；')}</div>`
    : '';

  document.getElementById('verdict-panel').innerHTML =
    `<div class="box-header"><h2 class="box-title">周易古筮经传研判</h2><span class="box-hint">观象玩辞 · 以经解经</span></div>`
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
    `<div class="box-header"><h2 class="box-title">大象君子处事法与古籍引文</h2></div>`
    + diag.classicalCitations.map((c) => `<blockquote class="maxim-quote">${escapeHtml(c.text)}<span class="maxim-source">—— ${escapeHtml(c.source)}</span></blockquote>`).join('');
}

/**
 * 渲染右侧《周易》本经原文折叠/标签区（支持本卦/变卦/互卦切换与动爻高亮）。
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
    `<div class="box-header">`
    + `<h2 class="box-title">《周易》经传原文</h2>`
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
 * 统一激活或清除工作台「左盘右断」双向爻位高亮。
 * @param {number[]} positions - 需要高亮的爻位数组（1..6）；空数组则清空高亮。
 * @returns {void}
 */
export function applyLineHighlights(positions) {
  const posSet = new Set(positions);
  const root = document.getElementById('workbench-active');
  root.querySelectorAll('[data-line-pos]').forEach((el) => {
    el.classList.toggle('is-line-highlighted', posSet.has(Number(el.dataset.linePos)));
  });
  root.querySelectorAll('[data-lines]').forEach((el) => {
    const nums = el.dataset.lines.split(',').map(Number).filter(Boolean);
    const matched = nums.some((n) => posSet.has(n));
    el.classList.toggle('is-line-highlighted', matched);
  });
}

/**
 * 为「左盘右断」工作台绑定双向悬停与点击锁定高亮事件。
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
    el.addEventListener('mouseenter', () => applyLineHighlights(parsePositions(el)));
    el.addEventListener('mouseleave', () => applyLineHighlights(state.lockedHighlightLines));
    el.addEventListener('click', (evt) => {
      if (evt.target.closest('[data-rule]')) return;
      const positions = parsePositions(el);
      const sameLock = positions.length === state.lockedHighlightLines.length
        && positions.every((p, i) => p === state.lockedHighlightLines[i]);
      state.lockedHighlightLines = sameLock ? [] : positions;
      applyLineHighlights(state.lockedHighlightLines);
    });
  });
}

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
  const detailEl = document.getElementById('lib-detail');
  detailEl.innerHTML = '<div class="lib-detail-placeholder"><p>正在查阅卷宗经传……</p></div>';

  try {
    const h = await apiJson(`/api/hexagram/${num}`);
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
      `<button type="button" class="btn-outline" data-jump-hex="${rel.hu.number}">互卦：${escapeHtml(rel.hu.fullName)}</button>`,
      `<button type="button" class="btn-outline" data-jump-hex="${rel.cuo.number}">错卦：${escapeHtml(rel.cuo.fullName)}</button>`,
      `<button type="button" class="btn-outline" data-jump-hex="${rel.zong.number}">综卦：${escapeHtml(rel.zong.fullName)}</button>`
    ].join('');

    detailEl.innerHTML =
      `<div class="lib-detail-head">`
      + renderHexagramSvg({ binary: h.binary, size: 'md', showLabels: true, interactive: false })
      + `<div>`
      + `<div class="box-hint">第 ${h.number} 卦 · ${escapeHtml(h.pinyin)}</div>`
      + `<h2 class="box-title" style="font-size:1.3rem;margin:2px 0 4px;">${escapeHtml(h.unicode)} ${escapeHtml(h.fullName)}</h2>`
      + `<div class="box-hint">${escapeHtml(h.palace)}宫（${escapeHtml(h.palaceElement)}）· ${escapeHtml(h.palaceRank)} · 世${h.shiLine}应${h.yingLine}${h.isLiuchong ? ' · 六冲卦' : ''}${h.isLiuhe ? ' · 六合卦' : ''}</div>`
      + `</div></div>`
      + `<div class="lib-related-row">${relatedBtns}</div>`
      + `<table class="najia-table" style="margin-bottom:14px;"><thead><tr><th>爻位</th><th>卦画</th><th>静态纳甲 · 六亲干支</th><th>世应</th></tr></thead><tbody>${najiaRows}</tbody></table>`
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
    document.getElementById('ledger-migrate-text').textContent = `发现 ${legacyItems.length} 条旧浏览器（localStorage）历史卦簿记录，可一键迁移入本地 SQLite 数据库持久管理。`;
    banner.classList.remove('is-hidden');
  } else {
    banner.classList.add('is-hidden');
  }
  return legacyItems;
}

/**
 * 按当前筛选条件从后端 SQLite 拉取卦簿列表并渲染结构化验卦反馈卡片。
 * @returns {Promise<void>}
 */
export async function loadLedgerReadings() {
  const listEl = document.getElementById('ledger-list');
  const params = new URLSearchParams();
  if (state.ledgerFilter.mode) params.set('mode', state.ledgerFilter.mode);
  if (state.ledgerFilter.outcome) params.set('outcome', state.ledgerFilter.outcome);
  if (state.ledgerFilter.search.trim()) params.set('search', state.ledgerFilter.search.trim());
  params.set('limit', '100');

  try {
    const data = await apiJson(`/api/readings?${params.toString()}`);
    state.readings = Array.isArray(data.items) ? data.items : [];
    state.readingsTotal = Number.isFinite(data.total) ? data.total : state.readings.length;
    document.getElementById('ledger-total-count').textContent = `共 ${state.readingsTotal} 条`;

    if (!state.readings.length) {
      listEl.innerHTML = '<div class="folio-box empty-stage"><p class="empty-symbol" aria-hidden="true">䷿</p><h3 class="empty-title">暂无匹配的 SQLite 卦录</h3><p class="empty-desc">在「诚心起卦」排盘后会自动入库，或调整上方筛选条件查看既有卷宗。</p></div>';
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

      return `<article class="ledger-card" data-ledger-id="${escapeHtml(item.chartId)}">`
        + `<div class="ledger-card-top">`
        + `<div>`
        + `<div class="ledger-meta-row">`
        + `<span class="school-pill">${escapeHtml(schoolName)}</span>`
        + `<span class="cat-pill">${escapeHtml(item.categoryName || item.categoryId || '综合')}</span>`
        + `<span class="strategy-mini-badge">策略 v${escapeHtml(stratVer)}</span>`
        + (aiCount > 0
          ? `<span class="rule-tag tone-good">已有 AI 解卦（${aiCount}）</span>`
          : `<span class="rule-tag">未 AI 解卦</span>`)
        + `<span class="verify-status-pill is-${escapeHtml(outcome)}">${escapeHtml(OUTCOME_LABELS[outcome] || outcome)}${escapeHtml(scoreText)}</span>`
        + `<span>${escapeHtml(createdText)}</span>`
        + `<span class="chart-id-code">${escapeHtml(item.chartId)}</span>`
        + `</div>`
        + `<h3 class="ledger-card-title">${escapeHtml(hexDesc)} — ${escapeHtml(item.question)}</h3>`
        + `</div>`
        + `<div style="display:flex;gap:8px;flex-shrink:0;">`
        + `<button type="button" class="btn-outline btn-ledger-open">重开此盘与对话</button>`
        + `<button type="button" class="btn-ghost btn-ledger-del">删除</button>`
        + `</div>`
        + `</div>`
        + (item.ruleSummary ? `<div class="ledger-summary-excerpt">${escapeHtml(item.ruleSummary)}</div>` : '')
        + buildVerifyFormHtml(item.chartId, item.verification)
        + `</article>`;
    }).join('');
  } catch (err) {
    listEl.innerHTML = `<div class="folio-box empty-stage"><p>加载 SQLite 卦簿失败：${escapeHtml(err.message)}</p></div>`;
  }
}

/**
 * 从 SQLite 加载指定编号的完整卦盘、历史 AI 对话与验卦记录并切换至工作台。
 * @param {string} chartId - 卦盘唯一编号。
 * @returns {Promise<void>}
 */
export async function openSavedReading(chartId) {
  try {
    const detail = await apiJson(`/api/readings/${encodeURIComponent(chartId)}`);
    const chart = detail.chart;
    if (detail.strategy && !chart.strategy) chart.strategy = detail.strategy;
    state.currentChart = chart;
    state.currentInterpretations = Array.isArray(detail.interpretations) ? detail.interpretations : [];
    state.currentVerification = detail.verification || null;
    state.scriptureTab = 'ben';
    state.lockedHighlightLines = [];
    renderWorkbench(chart);
    switchView('workbench');
    showToast(`已从 SQLite 恢复原盘与 ${state.currentInterpretations.length} 条 AI 对话`);
  } catch (err) {
    showToast(`重开卦盘失败：${err.message}`);
  }
}

/**
 * 并发拉取策略演进中心全部数据（AI 配置、验卦统计、当前策略、版本历史、优化提案）并渲染三板块。
 * @returns {Promise<void>}
 */
export async function loadStrategyCenter() {
  try {
    const [configsRes, analyticsRes, currentRes, versionsRes, optRes] = await Promise.all([
      apiJson('/api/ai/configs'),
      apiJson('/api/analytics'),
      apiJson('/api/strategy/current'),
      apiJson('/api/strategy/versions'),
      apiJson('/api/strategy/optimizations')
    ]);

    state.aiConfigs = Array.isArray(configsRes.items) ? configsRes.items : (Array.isArray(configsRes) ? configsRes : []);
    state.analytics = analyticsRes;
    state.activeStrategy = currentRes.strategy || currentRes;
    if (Array.isArray(currentRes.immutableLaws)) state.meta.immutableLaws = currentRes.immutableLaws;
    state.strategyVersions = Array.isArray(versionsRes.items) ? versionsRes.items : (Array.isArray(versionsRes) ? versionsRes : []);
    state.optimizationRuns = Array.isArray(optRes.items) ? optRes.items : (Array.isArray(optRes) ? optRes : []);

    if (configsRes.aiStatus) {
      state.aiStatus = configsRes.aiStatus;
    } else {
      const activeCfg = state.aiConfigs.find((c) => c.isActive);
      state.aiStatus = activeCfg
        ? { configured: activeCfg.provider !== 'local-rule', provider: activeCfg.provider, model: activeCfg.model, name: activeCfg.name }
        : { configured: false, provider: '', model: '', name: '' };
    }

    renderAiConfigSection();
    renderAnalyticsSection();
    renderStrategyControlSection();
    refreshHeaderStatus();
  } catch (err) {
    showToast(`加载策略演进中心失败：${err.message}`);
  }
}

/**
 * 渲染板块 A（AI 服务接入配置：服务商预设栏与已存多档位列表）。
 * @returns {void}
 */
export function renderAiConfigSection() {
  const presets = (state.meta.providerPresets || FALLBACK_PROVIDER_PRESETS).filter((p) => p.id !== 'local-rule' && p.provider !== 'local-rule');
  document.getElementById('ai-preset-bar').innerHTML = presets.map((p) => (
    `<button type="button" class="preset-chip" data-preset-id="${escapeHtml(p.id || p.provider)}">${escapeHtml(p.label || p.name || p.id)}</button>`
  )).join('');

  const listEl = document.getElementById('ai-configs-list');
  if (!state.aiConfigs.length) {
    listEl.innerHTML = '<div class="ai-empty-hint">尚未保存外部 AI 配置。点击上方常用服务商预设快速填充右侧表单，保存并测试连通后即可开启流式直解与 AI 策略优化。</div>';
    return;
  }

  listEl.innerHTML = state.aiConfigs.map((cfg) => (
    `<div class="ai-cfg-card${cfg.isActive ? ' is-active-cfg' : ''}" data-cfg-id="${escapeHtml(cfg.id)}">`
    + `<div class="ai-cfg-head">`
    + `<span class="ai-cfg-name">${escapeHtml(cfg.name)}</span>`
    + (cfg.isActive ? '<span class="verify-status-pill is-accurate">当前激活</span>' : '<span class="cat-pill">备用档位</span>')
    + `</div>`
    + `<div class="ai-cfg-meta">`
    + `<div>协议：${escapeHtml(cfg.provider)} · 模型：<strong>${escapeHtml(cfg.model)}</strong></div>`
    + `<div>地址：${escapeHtml(cfg.baseUrl || '（默认/本地）')}</div>`
    + `<div>密钥：${escapeHtml(cfg.apiKey || (cfg.hasApiKey ? '已安全存录' : '未配置密钥'))} · T=${escapeHtml(cfg.temperature ?? 0.4)} · Max=${escapeHtml(cfg.maxTokens ?? 2200)}</div>`
    + `</div>`
    + `<div class="ai-cfg-actions">`
    + `<button type="button" class="btn-outline btn-cfg-edit">编辑</button>`
    + `<button type="button" class="btn-outline btn-cfg-test-one">测试连通</button>`
    + (!cfg.isActive ? `<button type="button" class="btn-primary-sm btn-cfg-activate">设为激活</button>` : '')
    + `<button type="button" class="btn-ghost btn-cfg-delete">删除</button>`
    + `</div>`
    + `</div>`
  )).join('');
}

/**
 * 渲染板块 B（本地验卦数据洞察仪表盘：KPI 指标、各流派/占类准确率、应期分布、反馈标签云与版本效果对比）。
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
    `<div class="kpi-card"><div class="kpi-label">累计 SQLite 入库卦数</div><div class="kpi-value">${escapeHtml(totalReadings)}</div><div class="kpi-sub">全部本机持久化存档</div></div>`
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
    `<div class="insight-card"><h3 class="sub-block-title">各流派验卦准确率</h3>${renderBars(modeRows)}</div>`
    + `<div class="insight-card"><h3 class="sub-block-title">各占问分类准确率</h3>${renderBars(catRows)}</div>`
    + `<div class="insight-card"><h3 class="sub-block-title">应期对照分布（偏早 / 吻合 / 偏晚 / 未应验）</h3>${renderBars(timingRows, (it) => (it.key === 'exact' ? 'is-jade' : it.key === 'missed' ? 'is-cinnabar' : 'is-ochre'))}</div>`
    + `<div class="insight-card"><h3 class="sub-block-title">高频用户反馈标签云</h3>${tagCloudHtml}</div>`
    + `<div class="insight-card is-full-span"><h3 class="sub-block-title">策略版本演进前后效果对比</h3>${versionTableHtml}</div>`;
}

/**
 * 渲染板块 C（当前生效策略参数、古法铁律锁定区、AI 优化提案 Diff 审阅卡与策略版本时间线）。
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
    + `<strong style="margin-left:8px;font-family:var(--font-serif);font-size:1.02rem;">${escapeHtml(strat?.name || '正统基线策略 v1')}</strong>`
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
    + `<div style="margin-top:12px;"><div class="field-label">已习得本地经验准则（customGuidelines · ${guidelines.length} 条）</div>`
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
      : '<p class="box-hint" style="margin:0;">当前为原生基线，尚未沉淀自定义经验准则；提交验卦反馈并运行优化后将自动积累。</p>')
    + `</div>`;

  const laws = state.meta.immutableLaws || [];
  document.getElementById('immutable-laws-box').innerHTML =
    `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">`
    + `<h3 class="sub-block-title" style="margin:0;color:var(--cinnabar);">不可篡改古法铁律锁定区</h3>`
    + `<span class="mini-seal">古法<br>锁定</span>`
    + `</div>`
    + `<p class="box-hint" style="margin:6px 0 0;">以下易学根基受代码层安全护栏硬性锁死，AI 策略优化器仅在安全上下界内微调解卦侧重与推荐倾向，绝不触碰古法红线：</p>`
    + `<ol class="immutable-laws-list">${laws.map((law) => `<li>${escapeHtml(law)}</li>`).join('')}</ol>`;

  const runsEl = document.getElementById('optimization-runs-list');
  if (!state.optimizationRuns.length) {
    runsEl.innerHTML = '<div class="ai-empty-hint">尚无策略优化诊断记录。完成至少 1 条验卦反馈后，点击上方「生成 AI 诊断与优化提案」即可获得带字段级 Diff 对照的针对性优化方案。</div>';
  } else {
    runsEl.innerHTML = state.optimizationRuns.map((run) => {
      const statusText = run.status === 'applied' ? '已采纳生效' : run.status === 'rejected' ? '已驳回' : '待审阅提案';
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
            + `<td><strong>${escapeHtml(d.label || d.path)}</strong><div class="box-hint mono-input" style="font-size:0.73rem;">${escapeHtml(d.path)}</div></td>`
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
        + (run.diagnosisMarkdown ? `<div class="md-body" style="margin-bottom:10px;">${renderSafeMarkdown(run.diagnosisMarkdown)}</div>` : '')
        + (run.rationale ? `<p class="box-hint" style="margin:0 0 8px;">核心依据：${escapeHtml(run.rationale)}</p>` : '')
        + diffTableHtml
        + (warnings.length ? `<div class="opt-warnings-box"><strong>安全护栏裁剪提醒：</strong>${warnings.map(escapeHtml).join('；')}</div>` : '')
        + `<div class="opt-actions-row">`
        + `<div class="evidence-id-list">`
        + `<span class="box-hint">引用验卦编号：</span>`
        + (evidenceIds.length
          ? evidenceIds.map((cid) => `<button type="button" class="link-btn btn-open-evidence" data-evidence-id="${escapeHtml(cid)}">${escapeHtml(cid)}</button>`).join('')
          : '<span class="box-hint">无</span>')
        + `</div>`
        + (run.status === 'proposed'
          ? `<div style="display:flex;gap:8px;">`
            + `<button type="button" class="btn-primary-sm btn-apply-proposal">采纳生效</button>`
            + `<button type="button" class="btn-ghost btn-reject-proposal">驳回提案</button>`
            + `</div>`
          : '')
        + `</div>`
        + `</article>`;
    }).join('');
  }

  const versionsEl = document.getElementById('strategy-versions-list');
  versionsEl.innerHTML = state.strategyVersions.map((ver) => {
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
      + (!ver.isActive ? `<button type="button" class="btn-outline btn-rollback-version">一键回滚激活</button>` : '')
      + `</div>`
      + `</div>`
      + (ver.changeSummary ? `<div style="font-size:0.84rem;margin-bottom:3px;">${escapeHtml(ver.changeSummary)}</div>` : '')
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
  statusEl.textContent = apply ? '正在分析本地验卦样本并生成/应用新策略版本……' : '正在分析本地验卦样本并生成优化诊断提案……';

  try {
    const res = await apiJson('/api/strategy/optimize', {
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
  } catch (err) {
    statusEl.textContent = `策略优化提示：${err.message}`;
    showToast(`策略优化失败：${err.message}`);
  } finally {
    btnPropose.disabled = false;
    btnApply.disabled = false;
  }
}

/**
 * 启动前端应用：恢复本地主题、绑定全部五视图 DOM 交互并拉取后端 /api/meta 元数据与当前策略。
 * @returns {Promise<void>}
 */
export async function initApp() {
  let savedTheme = 'light';
  try {
    savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'light';
  } catch {
    savedTheme = 'light';
  }
  document.documentElement.setAttribute('data-theme', savedTheme);
  document.getElementById('theme-toggle-label').textContent = savedTheme === 'dark' ? '宣纸日间' : '曜墨暗夜';

  // 1. 顶部导航、AI 快捷状态入口、锁定原盘与主题切换
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.getElementById('btn-ai-status').addEventListener('click', () => switchView('strategy', 'ai-config-section'));
  document.getElementById('theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    document.getElementById('theme-toggle-label').textContent = next === 'dark' ? '宣纸日间' : '曜墨暗夜';
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // 忽略隐私模式写入限制
    }
  });
  document.getElementById('active-chart-pill').addEventListener('click', () => switchView('workbench'));
  document.getElementById('btn-go-cast').addEventListener('click', () => switchView('cast'));

  // 2. 起卦页：流派、占类、策略推荐切换与起卦方式
  document.querySelectorAll('.school-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectSchool(btn.dataset.mode));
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

  // 三钱摇卦与大衍筮法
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

  // 梅花起卦与手动录爻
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

  // 3. 工作台操作：复制、导出 HTML、SQLite 卦簿直达、AI 深度解卦、同盘追问与快捷验卦
  const copyText = async (text, msg) => {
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
    showToast(msg);
  };

  document.getElementById('btn-copy-text').addEventListener('click', () => {
    if (state.currentChart) copyText(state.currentChart.textChart, '已复制纯文本卦盘');
  });
  document.getElementById('btn-copy-prompt').addEventListener('click', () => {
    if (state.currentChart) copyText(state.currentChart.aiPrompt, '已复制零幻觉 AI 深度解卦 Prompt');
  });
  document.getElementById('btn-ai-copy-prompt').addEventListener('click', () => {
    if (state.currentChart) copyText(state.currentChart.aiPrompt, '已复制零幻觉 AI 深度解卦 Prompt');
  });
  document.getElementById('btn-export-html').addEventListener('click', async () => {
    if (!state.currentChart) return;
    try {
      const res = await fetch('/api/export-html', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state.currentChart)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const htmlText = await res.text();
      const blob = new Blob([htmlText], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `易道卷宗-${state.currentChart.hexagrams.ben.fullName}-${state.currentChart.chartId}.html`;
      link.click();
      URL.revokeObjectURL(url);
      showToast('已导出独立古典卷宗 HTML');
    } catch (err) {
      showToast(`导出 HTML 失败：${err.message}`);
    }
  });
  document.getElementById('btn-save-ledger').addEventListener('click', () => {
    switchView('ledger');
  });

  document.getElementById('btn-ai-interpret').addEventListener('click', () => {
    runAiInterpretation({ allowLocalFallback: false });
  });
  document.getElementById('btn-ai-local-fallback').addEventListener('click', () => {
    runAiInterpretation({ allowLocalFallback: true });
  });
  document.getElementById('btn-ai-goto-config').addEventListener('click', () => {
    switchView('strategy', 'ai-config-section');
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

  // 验卦表单统一事件委托（覆盖工作台快捷验卦卡与 SQLite 卦簿全部卡片）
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
      switchView('strategy', 'strategy-control-section');
      return;
    }

    const evBtn = evt.target.closest('.btn-open-evidence');
    if (evBtn) {
      openSavedReading(evBtn.dataset.evidenceId);
    }
  });

  // 4. 古籍规则标签悬停预览与点击固定
  document.addEventListener('mouseover', (evt) => {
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
  document.addEventListener('keydown', (evt) => {
    if (evt.key === 'Escape') closeRulePopover();
  });

  // 5. 六十四卦藏经阁筛选与详情查阅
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
    const jump = evt.target.closest('[data-jump-hex]');
    if (jump) openLibraryHexagram(Number(jump.dataset.jumpHex));
  });

  // 6. SQLite 卦簿与验卦视图交互（筛选、重开、删除、旧数据迁移、JSON 导入导出）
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
    ledgerSearchTimer = window.setTimeout(() => loadLedgerReadings(), 220);
  });

  document.getElementById('btn-migrate-legacy').addEventListener('click', async () => {
    const items = checkLegacyLocalLedger();
    if (!items.length) return;
    try {
      const res = await apiJson('/api/readings/import', { items });
      localStorage.removeItem(LEGACY_LEDGER_STORAGE_KEY);
      document.getElementById('ledger-migrate-banner').classList.add('is-hidden');
      showToast(`已成功迁移 ${res.imported ?? items.length} 条旧卦录至 SQLite 数据库`);
      loadLedgerReadings();
    } catch (err) {
      showToast(`迁移失败：${err.message}`);
    }
  });
  document.getElementById('btn-dismiss-legacy').addEventListener('click', () => {
    state.legacyDismissed = true;
    document.getElementById('ledger-migrate-banner').classList.add('is-hidden');
  });

  document.getElementById('ledger-list').addEventListener('click', async (evt) => {
    const card = evt.target.closest('[data-ledger-id]');
    if (!card) return;
    const chartId = card.dataset.ledgerId;

    if (evt.target.closest('.btn-ledger-open')) {
      await openSavedReading(chartId);
    } else if (evt.target.closest('.btn-ledger-del')) {
      try {
        await apiJson(`/api/readings/${encodeURIComponent(chartId)}`, undefined, 'DELETE');
        showToast('已从 SQLite 卦簿永久删除');
        loadLedgerReadings();
      } catch (err) {
        showToast(`删除失败：${err.message}`);
      }
    }
  });

  document.getElementById('btn-ledger-export').addEventListener('click', async () => {
    try {
      const fullList = await Promise.all(
        state.readings.map((r) => apiJson(`/api/readings/${encodeURIComponent(r.chartId)}`))
      );
      const blob = new Blob([JSON.stringify(fullList, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `易道卷宗-SQLite卦簿备份-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      showToast(`已导出 ${fullList.length} 条 SQLite 卦簿备份`);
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
      const res = await apiJson('/api/readings/import', { items: parsed });
      showToast(`导入 SQLite 成功：入库 ${res.imported ?? 0} 条，跳过 ${res.skipped ?? 0} 条`);
      loadLedgerReadings();
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    } finally {
      importFileInput.value = '';
    }
  });

  // 7. 策略演进中心：AI 服务预设填充、表单保存/测试/切换/删除、统计刷新、优化提案与版本回滚
  document.getElementById('ai-preset-bar').addEventListener('click', (evt) => {
    const btn = evt.target.closest('[data-preset-id]');
    if (!btn) return;
    const presetId = btn.dataset.presetId;
    const preset = (state.meta.providerPresets || FALLBACK_PROVIDER_PRESETS).find((p) => (p.id || p.provider) === presetId);
    if (!preset) return;
    document.getElementById('ai-cfg-id').value = '';
    document.getElementById('ai-form-heading').textContent = `新增配置 · ${preset.label || preset.name || presetId}`;
    document.getElementById('ai-cfg-name').value = `${preset.label || preset.name || presetId} 主力`;
    document.getElementById('ai-cfg-provider').value = preset.provider || preset.id;
    document.getElementById('ai-cfg-baseurl').value = preset.baseUrl || '';
    document.getElementById('ai-cfg-model').value = preset.defaultModel || preset.model || '';
    const keyInput = document.getElementById('ai-cfg-apikey');
    keyInput.value = '';
    keyInput.placeholder = preset.id === 'ollama' ? '本地 Ollama 可留空' : '请输入 API Key';
    document.getElementById('ai-test-result').classList.add('is-hidden');
  });

  document.getElementById('btn-toggle-apikey').addEventListener('click', () => {
    const input = document.getElementById('ai-cfg-apikey');
    const isPwd = input.type === 'password';
    input.type = isPwd ? 'text' : 'password';
    document.getElementById('btn-toggle-apikey').textContent = isPwd ? '隐藏' : '显示';
  });

  document.getElementById('btn-ai-cfg-reset').addEventListener('click', () => {
    document.getElementById('ai-config-form').reset();
    document.getElementById('ai-cfg-id').value = '';
    document.getElementById('ai-cfg-temp').value = '0.3';
    document.getElementById('ai-cfg-maxtokens').value = '2400';
    document.getElementById('ai-cfg-active').checked = true;
    document.getElementById('ai-cfg-apikey').placeholder = 'sk-...';
    document.getElementById('ai-form-heading').textContent = '新增 / 编辑 AI 服务配置';
    document.getElementById('ai-test-result').classList.add('is-hidden');
  });

  document.getElementById('ai-config-form').addEventListener('submit', async (evt) => {
    evt.preventDefault();
    const idVal = document.getElementById('ai-cfg-id').value;
    const parsedTemp = Number.parseFloat(document.getElementById('ai-cfg-temp').value);
    const parsedMaxTokens = Number.parseInt(document.getElementById('ai-cfg-maxtokens').value, 10);
    const payload = {
      id: idVal ? Number(idVal) : undefined,
      name: document.getElementById('ai-cfg-name').value.trim(),
      provider: document.getElementById('ai-cfg-provider').value,
      baseUrl: document.getElementById('ai-cfg-baseurl').value.trim(),
      apiKey: document.getElementById('ai-cfg-apikey').value.trim() || undefined,
      model: document.getElementById('ai-cfg-model').value.trim(),
      temperature: Number.isFinite(parsedTemp) ? parsedTemp : 0.4,
      maxTokens: Number.isFinite(parsedMaxTokens) ? parsedMaxTokens : 2200,
      isActive: document.getElementById('ai-cfg-active').checked
    };

    try {
      const saved = await apiJson('/api/ai/configs', payload);
      if (saved.config?.id) {
        document.getElementById('ai-cfg-id').value = String(saved.config.id);
        document.getElementById('ai-form-heading').textContent = `编辑配置 · ${saved.config.name}`;
        document.getElementById('ai-cfg-apikey').placeholder = saved.config.apiKey
          ? `已存密钥：${saved.config.apiKey}（留空则保留原密钥）`
          : '留空保留原密钥';
      }
      document.getElementById('ai-cfg-apikey').value = '';
      showToast(`AI 服务配置「${payload.name}」已保存`);
      await loadStrategyCenter();
    } catch (err) {
      showToast(`保存 AI 配置失败：${err.message}`);
    }
  });

  document.getElementById('btn-ai-cfg-test').addEventListener('click', async () => {
    const resultEl = document.getElementById('ai-test-result');
    resultEl.className = 'ai-test-result';
    resultEl.textContent = '正在发送健康探测请求测试模型连通性……';
    const idVal = document.getElementById('ai-cfg-id').value;
    const payload = {
      id: idVal ? Number(idVal) : undefined,
      name: document.getElementById('ai-cfg-name').value.trim() || undefined,
      provider: document.getElementById('ai-cfg-provider').value,
      baseUrl: document.getElementById('ai-cfg-baseurl').value.trim(),
      apiKey: document.getElementById('ai-cfg-apikey').value.trim() || undefined,
      model: document.getElementById('ai-cfg-model').value.trim()
    };

    try {
      const res = await apiJson('/api/ai/test', payload);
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
    }
  });

  document.getElementById('ai-configs-list').addEventListener('click', async (evt) => {
    const card = evt.target.closest('[data-cfg-id]');
    if (!card) return;
    const cfgId = Number(card.dataset.cfgId);
    const cfg = state.aiConfigs.find((c) => Number(c.id) === cfgId);
    if (!cfg) return;

    if (evt.target.closest('.btn-cfg-edit')) {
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
      document.getElementById('ai-cfg-temp').value = String(cfg.temperature ?? 0.3);
      document.getElementById('ai-cfg-maxtokens').value = String(cfg.maxTokens ?? 2400);
      document.getElementById('ai-cfg-active').checked = Boolean(cfg.isActive);
      document.getElementById('ai-test-result').classList.add('is-hidden');
    } else if (evt.target.closest('.btn-cfg-test-one')) {
      const resultEl = document.getElementById('ai-test-result');
      resultEl.className = 'ai-test-result';
      resultEl.textContent = `正在测试「${cfg.name}」连通性……`;
      try {
        const res = await apiJson('/api/ai/test', { configId: cfgId, id: cfgId });
        resultEl.className = `ai-test-result ${res.ok ? 'is-ok' : 'is-err'}`;
        resultEl.textContent = res.ok
          ? `「${cfg.name}」连通成功（${res.latencyMs ?? 0} ms）· 回执：${res.reply || 'OK'}`
          : `「${cfg.name}」连通失败：${res.error || '未知错误'}`;
      } catch (err) {
        resultEl.className = 'ai-test-result is-err';
        resultEl.textContent = `测试失败：${err.message}`;
      }
    } else if (evt.target.closest('.btn-cfg-activate')) {
      try {
        await apiJson(`/api/ai/configs/${cfgId}/activate`, {});
        showToast(`已激活 AI 服务「${cfg.name}」`);
        await loadStrategyCenter();
      } catch (err) {
        showToast(`激活失败：${err.message}`);
      }
    } else if (evt.target.closest('.btn-cfg-delete')) {
      try {
        await apiJson(`/api/ai/configs/${cfgId}`, undefined, 'DELETE');
        showToast(`已删除 AI 配置「${cfg.name}」`);
        await loadStrategyCenter();
      } catch (err) {
        showToast(`删除失败：${err.message}`);
      }
    }
  });

  document.getElementById('btn-refresh-analytics').addEventListener('click', () => loadStrategyCenter());
  document.getElementById('btn-opt-propose').addEventListener('click', () => runStrategyOptimize(false));
  document.getElementById('btn-opt-apply').addEventListener('click', () => runStrategyOptimize(true));

  document.getElementById('optimization-runs-list').addEventListener('click', async (evt) => {
    const card = evt.target.closest('[data-run-id]');
    if (!card) return;
    const runId = Number(card.dataset.runId);
    if (evt.target.closest('.btn-apply-proposal')) {
      try {
        const res = await apiJson(`/api/strategy/optimizations/${runId}/apply`, {});
        const verNum = res.appliedStrategy?.version || res.strategy?.version || '';
        showToast(`提案 #${runId} 已采纳并激活为 v${verNum}`);
        await loadStrategyCenter();
      } catch (err) {
        showToast(`采纳提案失败：${err.message}`);
      }
    } else if (evt.target.closest('.btn-reject-proposal')) {
      try {
        await apiJson(`/api/strategy/optimizations/${runId}/reject`, {});
        showToast(`已驳回提案 #${runId}`);
        await loadStrategyCenter();
      } catch (err) {
        showToast(`驳回提案失败：${err.message}`);
      }
    }
  });

  document.getElementById('strategy-versions-list').addEventListener('click', async (evt) => {
    const item = evt.target.closest('[data-version-id]');
    if (!item || !evt.target.closest('.btn-rollback-version')) return;
    const verId = Number(item.dataset.versionId);
    try {
      const res = await apiJson(`/api/strategy/versions/${verId}/activate`, {});
      showToast(`已回滚并激活策略 v${res.strategy?.version || verId}`);
      await loadStrategyCenter();
    } catch (err) {
      showToast(`回滚失败：${err.message}`);
    }
  });

  // 8. 初始化视觉状态并拉取后端 /api/meta（含 AI 状态、当前策略与反馈标签）
  renderCoinTray(['待', '待', '待'], false);
  selectSchool('liuyao');
  updateCalendarSummary();

  try {
    const meta = await apiJson('/api/meta');
    const presetsList = Array.isArray(meta.providerPresets)
      ? meta.providerPresets
      : (meta.providerPresets && typeof meta.providerPresets === 'object' ? Object.values(meta.providerPresets) : FALLBACK_PROVIDER_PRESETS);
    state.meta = {
      ...state.meta,
      ...meta,
      feedbackTags: Array.isArray(meta.feedbackTags) && meta.feedbackTags.length ? meta.feedbackTags : DEFAULT_FEEDBACK_TAGS,
      providerPresets: presetsList.length ? presetsList : FALLBACK_PROVIDER_PRESETS,
      immutableLaws: Array.isArray(meta.immutableLaws) ? meta.immutableLaws : []
    };
    if (meta.aiStatus) state.aiStatus = meta.aiStatus;
    if (meta.activeStrategy) {
      state.activeStrategy = meta.activeStrategy;
      const cs = meta.activeStrategy.config?.castingStrategy;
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
      document.getElementById('meta-classics-list').innerHTML = state.meta.classics
        .slice(0, 6)
        .map((b) => `<li>${escapeHtml(b.title)}（${escapeHtml(b.author)}）</li>`)
        .join('');
    }

    document.getElementById('lib-palace-filters').innerHTML = PALACE_NAMES
      .map((p) => `<button type="button" class="filter-chip${p === state.libFilter.palace ? ' is-active' : ''}" data-palace="${p}">${p === '全部' ? '全部八宫' : `${p}宫`}</button>`)
      .join('');

    renderLibraryGrid();
    refreshHeaderStatus();
    checkLegacyLocalLedger();
  } catch (err) {
    showToast(`加载元数据失败：${err.message}`);
  }
}

initApp();
