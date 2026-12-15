/**
 * @fileoverview 视图六「Web 管理后台」前端业务控制器（纯原生 ESM）。
 * 负责多用户全生命周期治理、注册审核与全站策略、邀请码配额、跨用户数据稽核、
 * 选定样本定向决策优化、免验卦手动策略微调下发、定向提案多维搜索与原子回退（含 409 冲突明细诊断）以及安全审计日志。
 */

import { DEFAULT_STRATEGY_CONFIG } from './offline-engine.js';
import { createStrategyEditor } from './strategy-editor.js';

const ADMIN_PROPOSAL_SOURCE_LABELS = {
  manual: '手动策略微调',
  ai: 'AI 智能诊断',
  statistical: '确定性统计优化器'
};

const ADMIN_AI_SCOPE_META = {
  all_users: {
    label: '全员共享',
    tone: 'tone-good',
    desc: '全站所有用户（含已登录成员与本机访问）均可开箱即用该托管通道。'
  },
  selected_users: {
    label: '定向用户',
    tone: 'tone-info',
    desc: '仅下方指定的目标用户可见并使用该托管通道，未命中用户不可见也不可调用。'
  },
  admins_only: {
    label: '仅管理员',
    tone: 'tone-ochre',
    desc: '仅系统管理员可见与调用，适合新模型上线前灰度验证。'
  }
};

const AI_ACCESS_MODE_META = {
  managed_targeted: { label: '定向托管', cls: 'tone-info' },
  managed_global: { label: '全员托管', cls: 'tone-good' },
  personal: { label: '个人自配', cls: 'tone-ochre' },
  none: { label: '未配 AI', cls: '' }
};

const ANN_LEVEL_META = {
  info: { label: '常规通知', cls: 'tone-info' },
  success: { label: '更新喜讯', cls: 'tone-good' },
  warning: { label: '维护提醒', cls: 'tone-warn' },
  danger: { label: '紧急公告', cls: 'tone-danger' }
};

const ANN_AUDIENCE_META = {
  all: '全站访问者',
  authenticated: '仅已登录用户',
  users: '仅普通用户'
};

const ANN_STATUS_META = {
  active: { label: '生效中', cls: 'is-active' },
  scheduled: { label: '待生效', cls: 'is-pending' },
  expired: { label: '已过期', cls: 'is-expired' },
  disabled: { label: '已停用', cls: 'is-disabled' }
};

/**
 * 将 ISO 时间戳转换为 `<input type="datetime-local">` 所需的本地时间字符串。
 * @param {string|null|undefined} iso - ISO-8601 时间字符串。
 * @returns {string} `YYYY-MM-DDTHH:mm` 格式字符串或空串。
 */
function toLocalDatetimeInputValue(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

/**
 * 计算公告在当前时刻的有效状态枚举。
 * @param {object} ann - 公告对象。
 * @returns {'active'|'scheduled'|'expired'|'disabled'} 有效展示状态。
 */
function resolveAnnouncementStatus(ann) {
  if (ann.effectiveStatus && ANN_STATUS_META[ann.effectiveStatus]) return ann.effectiveStatus;
  if (!ann.enabled) return 'disabled';
  const now = Date.now();
  if (ann.startsAt && new Date(ann.startsAt).getTime() > now) return 'scheduled';
  if (ann.expiresAt && new Date(ann.expiresAt).getTime() <= now) return 'expired';
  return 'active';
}

/**
 * 格式化管理员原子回退 409 冲突清单为可读多行文本，便于快速定位版本漂移目标。
 * @param {Array<object>} conflicts - 服务端返回的冲突目标数组。
 * @returns {string} 可读冲突详情文本。
 */
function formatRollbackConflictLines(conflicts) {
  if (!Array.isArray(conflicts) || !conflicts.length) return '';
  return conflicts.map((c, idx) => {
    const label = c.ownerLabel || c.ownerId || '未知目标';
    const verInfo = c.expectedVersion != null && c.currentVersion != null
      ? `（下发版本 v${c.expectedVersion}，当前已变为 v${c.currentVersion}）`
      : '';
    return `${idx + 1}. ${label}：${c.reason || '策略版本已漂移'}${verInfo}`;
  }).join('\n');
}

/**
 * 创建管理后台业务控制器并绑定主应用共享状态与服务方法。
 * @param {object} ctx - 主应用注入的上下文依赖对象。
 * @returns {object} 管理后台控制器方法集合。
 */
export function createAdminController(ctx) {
  const {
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
  } = ctx;

  let adminManualEditor = null;
  let adminManualDirty = false;
  let adminOptSearchTimer = null;

  /**
   * 确保管理后台手动策略微调编辑器已挂载到 DOM。
   * @returns {object|null} 编辑器实例。
   */
  const ensureAdminManualEditor = () => {
    const mountEl = document.getElementById('admin-manual-editor-mount');
    if (!mountEl) return null;
    if (!adminManualEditor) {
      adminManualEditor = createStrategyEditor(mountEl, {
        idPrefix: 'admin-se',
        formatVal: formatStrategyParamVal,
        getCategories: () => state.meta.categories || [],
        onChange: (snap) => {
          adminManualDirty = snap.hasChanges;
          const badge = document.getElementById('admin-manual-diff-badge');
          const btnPropose = document.getElementById('btn-admin-manual-propose');
          const btnApply = document.getElementById('btn-admin-manual-apply');
          if (badge) {
            badge.textContent = snap.hasChanges ? `待下发 ${snap.diff.length} 项改动` : '与基线模板一致';
            badge.className = `verify-status-pill ${snap.hasChanges ? 'is-partial' : ''}`;
          }
          if (btnPropose) btnPropose.disabled = !snap.hasChanges;
          if (btnApply) btnApply.disabled = !snap.hasChanges;
        }
      });
    }
    return adminManualEditor;
  };

  /**
   * 同步管理后台手动微调编辑器的基线配置（默认取全局默认策略模板）。
   * @param {boolean} [forceReset=false] - 是否强制用基线重置草稿。
   * @returns {void}
   */
  const syncAdminManualEditor = (forceReset = false) => {
    const ed = ensureAdminManualEditor();
    if (!ed) return;
    const baseCfg = state.admin.globalStrategy?.config || state.activeStrategy?.config || DEFAULT_STRATEGY_CONFIG;
    ed.setBaseline(baseCfg, { keepDraft: !forceReset && adminManualDirty });
    if (forceReset) adminManualDirty = false;
  };

  /**
   * 切换管理后台定向决策模式（基于验卦样本智能分析 vs 手动策略微调）。
   * @param {'sample'|'manual'} mode - 目标决策模式。
   * @returns {void}
   */
  const setAdminDecisionMode = (mode) => {
    const nextMode = mode === 'manual' ? 'manual' : 'sample';
    state.admin.decisionMode = nextMode;
    document.querySelectorAll('[data-admin-decision-mode]').forEach((btn) => {
      const active = btn.dataset.adminDecisionMode === nextMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    document.getElementById('admin-decision-sample-box')?.classList.toggle('is-hidden', nextMode !== 'sample');
    document.getElementById('admin-decision-manual-box')?.classList.toggle('is-hidden', nextMode !== 'manual');
    const cohortCard = document.getElementById('admin-cohort-summary-box');
    if (cohortCard) {
      cohortCard.classList.toggle('is-manual-mode', nextMode === 'manual');
    }
    if (nextMode === 'manual') {
      syncAdminManualEditor(false);
    }
  };

  /**
   * 清空管理后台内存缓存与勾选态（登出或切换非管理员账号时调用）。
   * @returns {void}
   */
  const resetAdminRuntimeState = () => {
    state.admin.overview = null;
    state.admin.settings = null;
    state.admin.users = [];
    state.admin.usersTotal = 0;
    state.admin.userPage = 1;
    state.admin.reviews = [];
    state.admin.reviewsPendingCount = 0;
    state.admin.invites = [];
    state.admin.invitesActiveCount = 0;
    state.admin.invitesTotal = 0;
    state.admin.invitesStatusCounts = {};
    state.admin.editingInviteId = null;
    state.admin.recentlyCreatedInvites = [];
    state.admin.accessCodes = [];
    state.admin.accessCodesActiveCount = 0;
    state.admin.accessCodesTotal = 0;
    state.admin.accessCodesStatusCounts = {};
    state.admin.editingAccessCodeId = null;
    state.admin.recentlyCreatedAccessCodes = [];
    state.admin.expandedAccessCodeUsagesId = null;
    state.admin.readings = [];
    state.admin.readingsTotal = 0;
    state.admin.optimizations = [];
    state.admin.optimizationsTotal = 0;
    state.admin.optimizationsStatusCounts = {};
    state.admin.globalStrategy = null;
    state.admin.auditLogs = [];
    state.admin.auditTotal = 0;
    state.admin.auditPage = 1;
    state.admin.selectedUserIds = [];
    state.admin.selectedReviewIds = [];
    state.admin.selectedChartIds = [];
    state.admin.selectedChartMeta = {};
    state.admin.expandedDetailUserId = null;
    state.admin.userDetailCache = {};
    state.admin.expandedVerifyChartKey = null;
    state.admin.aiConfigs = [];
    state.admin.aiPolicy = null;
    state.admin.aiStats = null;
    state.admin.aiFormReasoning = 'auto';
    state.admin.aiFormScope = 'all_users';
    state.admin.aiFormTargetUserIds = [];
    state.admin.aiFetchedModels = [];
    state.admin.aiFetchedModelsFilter = '';
    state.admin.aiUserPickerSearch = '';
    state.admin.announcements = [];
    state.admin.announcementsTotal = 0;
    state.admin.announcementsActiveCount = 0;
    adminManualDirty = false;
  };

  /**
   * 设置管理员定向决策更新的下发目标范围（全局默认 / 所选用户 / 全站用户）。
   * @param {'global_default'|'selected_users'|'all_users'} scope - 下发目标范围枚举。
   * @returns {void}
   */
  const setAdminTargetScope = (scope) => {
    const nextScope = ADMIN_SCOPE_META[scope] ? scope : 'global_default';
    state.admin.targetScope = nextScope;
    document.querySelectorAll('[data-admin-target-scope]').forEach((btn) => {
      const active = btn.dataset.adminTargetScope === nextScope;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    const descEl = document.getElementById('admin-target-scope-desc');
    if (descEl) descEl.textContent = ADMIN_SCOPE_META[nextScope].desc;
  };

  /**
   * 仅拉取管理后台顶部 4 格总览 KPI 指标数据并刷新视图与角标。
   * @returns {Promise<void>}
   */
  const loadAdminOverviewOnly = async () => {
    if (!isCurrentUserAdmin()) return;
    const overview = await apiJson('/api/admin/overview');
    state.admin.overview = overview;
    if (overview.settings) {
      state.admin.settings = overview.settings;
      renderAdminSettings();
    }
    renderAdminOverview();
  };

  /**
   * 拉取全站注册与邀请策略设置（对接 `GET /api/admin/settings`）并同步控件状态。
   * @returns {Promise<void>}
   */
  const loadAdminSettings = async () => {
    if (!isCurrentUserAdmin()) return;
    try {
      const res = await apiJson('/api/admin/settings');
      state.admin.settings = res.settings || res.policy || res;
      renderAdminSettings();
    } catch (err) {
      showToast(`读取注册策略失败：${err.message}`);
    }
  };

  /**
   * 将 `state.admin.settings` 同步渲染到「用户审核 → 全站注册与邀请策略设置」Bento 卡片。
   * @returns {void}
   */
  const renderAdminSettings = () => {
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
    const reqLoginEl = document.getElementById('admin-set-require-login');
    if (reqLoginEl) reqLoginEl.checked = Boolean(s.requireLoginToAccess);
    const allowAcEl = document.getElementById('admin-set-allow-access-code');
    if (allowAcEl) allowAcEl.checked = Boolean(s.allowAccessCode);
    const acHoursEl = document.getElementById('admin-set-access-session-hours');
    if (acHoursEl) acHoursEl.value = String(s.accessCodeSessionHours ?? 24);
    const acWarnEl = document.getElementById('admin-access-code-policy-warn');
    if (acWarnEl) acWarnEl.classList.toggle('is-hidden', Boolean(s.allowAccessCode));
  };

  /**
   * 提交全站注册与邀请策略配置（对接 `PUT /api/admin/settings`）。
   * @returns {Promise<void>}
   */
  const handleAdminSaveSettings = async () => {
    const btn = document.getElementById('btn-admin-save-settings');
    const msgEl = document.getElementById('admin-settings-msg');
    const activeModeBtn = document.querySelector('[data-admin-policy-mode].is-active');
    const rawAcHours = Number.parseInt(document.getElementById('admin-set-access-session-hours')?.value || '24', 10);
    const payload = {
      registrationMode: activeModeBtn ? activeModeBtn.dataset.adminPolicyMode : 'open',
      allowUserInvite: document.getElementById('admin-set-allow-user-invite').checked,
      userInviteAutoApprove: document.getElementById('admin-set-user-invite-auto').checked,
      requireEmailOnRegister: document.getElementById('admin-set-require-email').checked,
      requireReasonOnApproval: document.getElementById('admin-set-require-reason').checked,
      userInviteQuota: Math.max(0, Math.min(1000, Number.parseInt(document.getElementById('admin-set-user-invite-quota').value, 10) || 0)),
      requireLoginToAccess: Boolean(document.getElementById('admin-set-require-login')?.checked),
      allowAccessCode: Boolean(document.getElementById('admin-set-allow-access-code')?.checked),
      accessCodeSessionHours: Math.max(1, Math.min(720, Number.isFinite(rawAcHours) ? rawAcHours : 24))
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
  };

  /**
   * 同步「用户审核」子页签中的待审核红金角标与批量已选计数条。
   * @returns {void}
   */
  const syncAdminReviewSelectionUi = () => {
    const pendingCount = state.admin.reviewsPendingCount;
    const badgeEl = document.getElementById('admin-tab-reviews-badge');
    badgeEl.textContent = String(pendingCount);
    badgeEl.className = `subtab-badge${pendingCount > 0 ? ' is-alert-badge' : ''}`;
    const selCount = state.admin.selectedReviewIds.length;
    document.getElementById('admin-selected-reviews-text').textContent = selCount > 0
      ? `已选 ${selCount} 条注册申请，可一键批量通过或驳回`
      : '已选 0 条注册申请';
  };

  /**
   * 渲染管理后台「用户审核」注册申请卡片列表。
   * @returns {void}
   */
  const renderAdminReviews = () => {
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
      const avatarHtml = renderAvatarMarkup(u, u.displayName || u.username || '易');
      const createdStr = u.createdAt ? String(u.createdAt).slice(0, 19).replace('T', ' ') : '';
      const reviewedStr = u.reviewedAt ? String(u.reviewedAt).slice(0, 19).replace('T', ' ') : '';
      const isPending = u.status === 'pending';

      return `<article class="admin-review-card${isSel ? ' is-selected' : ''}" data-review-user-id="${escapeHtml(u.id)}">`
        + `<div class="admin-review-head">`
        + `<label class="admin-user-check-label">`
        + `<input type="checkbox" class="admin-checkbox admin-review-checkbox" value="${escapeHtml(u.id)}"${isSel ? ' checked' : ''} aria-label="选定申请 ${escapeHtml(u.username)}">`
        + `<span class="admin-user-avatar" aria-hidden="true">${avatarHtml}</span>`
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
  };

  /**
   * 拉取管理后台「用户审核」队列数据（对接 `GET /api/admin/reviews`）。
   * @returns {Promise<void>}
   */
  const loadAdminReviews = async () => {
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
  };

  /**
   * 渲染管理后台「邀请码管理」列表卡片。
   * @returns {void}
   */
  const renderAdminInvites = () => {
    document.getElementById('admin-tab-invites-badge').textContent = String(state.admin.invitesActiveCount);
    const counts = state.admin.invitesStatusCounts || {};
    const statusSel = document.getElementById('admin-invite-status-filter');
    if (statusSel && counts.total !== undefined) {
      const labels = {
        all: `全部状态 (${counts.total ?? 0})`,
        active: `生效中 (${counts.active ?? 0})`,
        exhausted: `已用完 (${counts.exhausted ?? 0})`,
        expired: `已过期 (${counts.expired ?? 0})`,
        revoked: `已吊销 (${counts.revoked ?? 0})`
      };
      [...statusSel.options].forEach((opt) => {
        if (labels[opt.value]) opt.textContent = labels[opt.value];
      });
    }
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
      const isEditing = state.admin.editingInviteId === inv.id;

      const editFormHtml = isEditing
        ? `<form class="admin-invite-edit-form" data-edit-invite-id="${escapeHtml(inv.id)}">`
          + `<div class="admin-edit-grid">`
          + `<label class="field-group compact-field"><span class="field-label">次数上限（0=不限）</span><input type="number" name="maxUses" class="text-input mono-input" min="0" max="10000" value="${escapeHtml(maxUses)}"></label>`
          + `<label class="field-group compact-field"><span class="field-label">重设有效期（天，留空不变，0=永久）</span><input type="number" name="expiresInDays" class="text-input mono-input" min="0" max="3650" placeholder="留空不修改"></label>`
          + `<label class="field-group compact-field"><span class="field-label">限定邮箱（留空不限）</span><input type="email" name="boundEmail" class="text-input mono-input" value="${escapeHtml(inv.boundEmail || '')}" placeholder="user@example.com"></label>`
          + `<label class="field-group compact-field"><span class="field-label">备注</span><input type="text" name="note" class="text-input" maxlength="200" value="${escapeHtml(inv.note || '')}" placeholder="备注说明"></label>`
          + `</div>`
          + `<div class="admin-user-actions">`
          + `<button type="submit" class="btn-primary-sm btn-xs">保存修改</button>`
          + `<button type="button" class="btn-ghost btn-xs btn-admin-inv-edit-cancel">取消</button>`
          + `</div>`
          + `</form>`
        : '';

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
        + `<button type="button" class="btn-outline btn-xs btn-admin-inv-edit">${isEditing ? '收起编辑' : '编辑'}</button>`
        + (eff === 'active'
          ? `<button type="button" class="btn-danger-outline btn-xs btn-admin-inv-revoke">吊销</button>`
          : (inv.status === 'revoked' ? `<button type="button" class="btn-outline btn-xs btn-admin-inv-enable">重新启用</button>` : ''))
        + `<button type="button" class="btn-ghost btn-xs btn-admin-inv-delete">删除</button>`
        + `</div>`
        + editFormHtml
        + `</article>`;
    }).join('');
  };

  /**
   * 拉取管理后台「邀请码管理」列表与核销追踪记录（对接 `GET /api/admin/invites`）。
   * @returns {Promise<void>}
   */
  const loadAdminInvites = async () => {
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
      state.admin.invitesStatusCounts = res.statusCounts || {};
      renderAdminInvites();
    } catch (err) {
      showToast(`读取邀请码列表失败：${err.message}`);
    }
  };

  /**
   * 处理管理员批量生成邀请码提交并高亮展示新生成的邀请码及一键复制入口。
   * @param {Event} evt - 表单提交事件。
   * @returns {Promise<void>}
   */
  const handleAdminCreateInvites = async (evt) => {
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
  };

  /**
   * 渲染管理后台「网站访问码管理」列表卡片（支持查看剩余次数、活跃通行证、最近访问记录与行内编辑）。
   * @returns {void}
   */
  const renderAdminAccessCodes = () => {
    const badgeEl = document.getElementById('admin-tab-access-codes-badge');
    if (badgeEl) badgeEl.textContent = String(state.admin.accessCodesActiveCount ?? 0);
    const allowAccessCode = Boolean((state.admin.settings || state.authPolicy)?.allowAccessCode);
    const warnEl = document.getElementById('admin-access-code-policy-warn');
    if (warnEl) warnEl.classList.toggle('is-hidden', allowAccessCode);

    const counts = state.admin.accessCodesStatusCounts || {};
    const statusSel = document.getElementById('admin-ac-status-filter');
    if (statusSel && counts.total !== undefined) {
      const labels = {
        all: `全部状态 (${counts.total ?? 0})`,
        active: `生效中 (${counts.active ?? 0})`,
        exhausted: `次数已用尽 (${counts.exhausted ?? 0})`,
        expired: `已过期 (${counts.expired ?? 0})`,
        revoked: `已吊销 (${counts.revoked ?? 0})`
      };
      [...statusSel.options].forEach((opt) => {
        if (labels[opt.value]) opt.textContent = labels[opt.value];
      });
    }

    const container = document.getElementById('admin-access-codes-list');
    if (!container) return;
    const items = state.admin.accessCodes || [];
    if (!items.length) {
      container.innerHTML = '<div class="folio-box empty-stage" style="grid-column:1/-1;margin:0;"><p class="empty-symbol" aria-hidden="true">䷀</p><h3 class="empty-title">暂无匹配的网站访问码</h3><p class="empty-desc">可在上方签发面向访客的限次通行访问码，自由控制可用次数与单次通行时长。</p></div>';
      return;
    }

    container.innerHTML = items.map((ac) => {
      const eff = ac.effectiveStatus || ac.status || 'active';
      const stMeta = INVITE_STATUS_META[eff] || INVITE_STATUS_META.active;
      const maxUses = Number(ac.maxUses ?? 1);
      const usedCount = Number(ac.usedCount ?? 0);
      const maxLabel = maxUses === 0 ? '不限' : String(maxUses);
      const remainLabel = maxUses === 0 ? '不限余量' : `剩 ${Math.max(0, maxUses - usedCount)} 次`;
      const pct = maxUses > 0 ? Math.min(100, Math.round((usedCount / maxUses) * 100)) : (usedCount > 0 ? 100 : 0);
      const expStr = ac.expiresAt ? String(ac.expiresAt).slice(0, 16).replace('T', ' ') : '永久有效';
      const creator = ac.createdByName || ac.createdBy || '管理员';
      const usages = Array.isArray(ac.usages) ? ac.usages : [];
      const isEditing = state.admin.editingAccessCodeId === ac.id;
      const showUsages = state.admin.expandedAccessCodeUsagesId === ac.id;

      const editFormHtml = isEditing
        ? `<form class="admin-access-code-edit-form" data-edit-ac-id="${escapeHtml(ac.id)}">`
          + `<div class="admin-edit-grid">`
          + `<label class="field-group compact-field"><span class="field-label">允许次数（0=不限）</span><input type="number" name="maxUses" class="text-input mono-input" min="0" max="10000" value="${escapeHtml(maxUses)}"></label>`
          + `<label class="field-group compact-field"><span class="field-label">单次通行时长（小时）</span><input type="number" name="sessionHours" class="text-input mono-input" min="1" max="720" value="${escapeHtml(ac.sessionHours ?? 24)}"></label>`
          + `<label class="field-group compact-field"><span class="field-label">重设有效期（天，留空不变，0=永久）</span><input type="number" name="expiresInDays" class="text-input mono-input" min="0" max="3650" placeholder="留空不修改"></label>`
          + `<label class="field-group compact-field"><span class="field-label">备注</span><input type="text" name="note" class="text-input" maxlength="200" value="${escapeHtml(ac.note || '')}" placeholder="备注说明"></label>`
          + `</div>`
          + `<div class="admin-user-actions">`
          + `<button type="submit" class="btn-primary-sm btn-xs">保存修改</button>`
          + `<button type="button" class="btn-ghost btn-xs btn-admin-ac-edit-cancel">取消</button>`
          + `</div>`
          + `</form>`
        : '';

      const usagesHtml = showUsages && usages.length
        ? `<div class="admin-ac-usages-log">${usages.map((u) => (
          `<div class="admin-ac-usage-row"><span>${escapeHtml(String(u.usedAt || '').slice(0, 19).replace('T', ' '))}</span><span>${escapeHtml(u.ip || '未知 IP')} · ${escapeHtml(u.deviceLabel || 'Web')}</span></div>`
        )).join('')}</div>`
        : '';

      return `<article class="admin-invite-card${eff !== 'active' ? ' is-inactive-invite' : ''}" data-admin-ac-id="${escapeHtml(ac.id)}" data-admin-ac-code="${escapeHtml(ac.code)}">`
        + `<div class="admin-invite-card-head">`
        + `<div class="admin-invite-code-group">`
        + `<code class="invite-code-mono is-lg">${escapeHtml(ac.code)}</code>`
        + `<span class="admin-status-badge ${stMeta.cls}">${stMeta.label}</span>`
        + `<span class="rule-tag tone-info">单次 ${escapeHtml(ac.sessionHours ?? 24)}h</span>`
        + (ac.activeSessionsCount > 0 ? `<span class="rule-tag tone-good">在线访客 ${escapeHtml(ac.activeSessionsCount)}</span>` : '')
        + `</div>`
        + `<div class="admin-invite-copy-btns">`
        + `<button type="button" class="btn-outline btn-xs btn-admin-ac-copy-code">复制访问码</button>`
        + `<button type="button" class="btn-secondary btn-xs btn-admin-ac-copy-link">复制直达链接</button>`
        + `</div>`
        + `</div>`
        + `<div class="admin-invite-progress-row">`
        + `<span class="box-hint">已用次数：<strong>${usedCount} / ${maxLabel}</strong>（${escapeHtml(remainLabel)}）</span>`
        + `<div class="invite-progress-bar"><span class="invite-progress-fill" style="width:${pct}%"></span></div>`
        + `<span class="box-hint">到期：${escapeHtml(expStr)}</span>`
        + `</div>`
        + `<div class="admin-invite-meta-row">`
        + `<span>签发：<strong>${escapeHtml(creator)}</strong></span>`
        + (ac.lastUsedAt ? `<span>最近访问：${escapeHtml(String(ac.lastUsedAt).slice(0, 16).replace('T', ' '))}</span>` : '')
        + (ac.note ? `<span>备注：${escapeHtml(ac.note)}</span>` : '')
        + `</div>`
        + `<div class="admin-user-actions">`
        + `<button type="button" class="btn-outline btn-xs btn-admin-ac-edit">${isEditing ? '收起编辑' : '调整次数 / 设置'}</button>`
        + (usages.length ? `<button type="button" class="btn-ghost btn-xs btn-admin-ac-usages">${showUsages ? '收起记录' : `访问记录 (${usages.length})`}</button>` : '')
        + (eff === 'active'
          ? `<button type="button" class="btn-danger-outline btn-xs btn-admin-ac-revoke">吊销并踢出</button>`
          : (ac.status === 'revoked' ? `<button type="button" class="btn-outline btn-xs btn-admin-ac-enable">重新启用</button>` : ''))
        + `<button type="button" class="btn-ghost btn-xs btn-admin-ac-delete">删除</button>`
        + `</div>`
        + usagesHtml
        + editFormHtml
        + `</article>`;
    }).join('');
  };

  /**
   * 拉取管理后台「网站访问码管理」列表（对接 `GET /api/admin/access-codes`）。
   * @returns {Promise<void>}
   */
  const loadAdminAccessCodes = async () => {
    if (!isCurrentUserAdmin()) return;
    const { status, search } = state.admin.accessCodesFilter;
    const params = new URLSearchParams();
    if (status && status !== 'all') params.set('status', status);
    if (search.trim()) params.set('search', search.trim());
    try {
      const res = await apiJson(`/api/admin/access-codes?${params.toString()}`);
      state.admin.accessCodes = Array.isArray(res.items) ? res.items : [];
      state.admin.accessCodesTotal = Number(res.total ?? state.admin.accessCodes.length);
      state.admin.accessCodesActiveCount = Number(res.activeCount ?? state.admin.accessCodes.filter((i) => (i.effectiveStatus || i.status) === 'active').length);
      state.admin.accessCodesStatusCounts = res.statusCounts || {};
      renderAdminAccessCodes();
    } catch (err) {
      showToast(`读取访问码列表失败：${err.message}`);
    }
  };

  /**
   * 处理管理员批量签发网站访问码提交并高亮回执直达链接。
   * @param {Event} evt - 表单提交事件。
   * @returns {Promise<void>}
   */
  const handleAdminCreateAccessCodes = async (evt) => {
    evt.preventDefault();
    const btn = document.getElementById('btn-admin-create-access-codes');
    const count = Math.max(1, Math.min(20, Number.parseInt(document.getElementById('admin-ac-count').value, 10) || 1));
    const prefix = document.getElementById('admin-ac-prefix').value.trim() || 'AK';
    const rawMaxUses = Number.parseInt(document.getElementById('admin-ac-max-uses').value, 10);
    const maxUses = Number.isFinite(rawMaxUses) ? Math.max(0, Math.min(10000, rawMaxUses)) : 5;
    const expiresInDays = Number.parseInt(document.getElementById('admin-ac-expires').value, 10);
    const rawHours = document.getElementById('admin-ac-session-hours').value.trim();
    const sessionHours = rawHours !== '' ? Number.parseInt(rawHours, 10) : undefined;
    const note = document.getElementById('admin-ac-note').value.trim();

    btn.disabled = true;
    btn.textContent = '生成中…';
    try {
      const res = await apiJson('/api/admin/access-codes', {
        count,
        prefix,
        maxUses,
        expiresInDays: Number.isFinite(expiresInDays) && expiresInDays > 0 ? expiresInDays : undefined,
        sessionHours: Number.isFinite(sessionHours) ? sessionHours : undefined,
        note: note || undefined
      });
      const created = Array.isArray(res.items) ? res.items : (res.accessCode ? [res.accessCode] : []);
      state.admin.recentlyCreatedAccessCodes = created;
      const box = document.getElementById('admin-ac-created-box');
      const listEl = document.getElementById('admin-ac-created-list');
      listEl.innerHTML = created.map((ac) => (
        `<div class="admin-inv-created-chip">`
        + `<code class="invite-code-mono">${escapeHtml(ac.code)}</code>`
        + `<button type="button" class="link-btn btn-copy-created-ac-link" data-code="${escapeHtml(ac.code)}">复制链接</button>`
        + `</div>`
      )).join('');
      box.classList.remove('is-hidden');
      document.getElementById('admin-ac-note').value = '';
      showToast(`已成功签发 ${created.length} 枚网站访问码`);
      await Promise.all([loadAdminOverviewOnly(), loadAdminAccessCodes(), loadAdminAuditLogs()]);
    } catch (err) {
      showToast(`生成访问码失败：${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '立即生成访问码';
    }
  };

  /**
   * 加载单用户深度详情与治理面板数据（对接 `GET /api/admin/users/:id/data`）。
   * @param {string} userId - 目标用户 ID。
   * @returns {Promise<void>}
   */
  const loadAdminUserDetail = async (userId) => {
    if (!isCurrentUserAdmin() || !userId) return;
    try {
      const res = await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/data`);
      state.admin.userDetailCache[userId] = res;
      renderAdminUsers();
    } catch (err) {
      showToast(`加载用户详情失败：${err.message}`);
    }
  };

  /**
   * 执行管理员对用户的批量治理动作。
   * @param {string[]} userIds - 目标用户 ID 数组。
   * @param {'approve'|'reject'|'enable'|'disable'|'set_role'} action - 批量治理动作。
   * @param {object} [extra={}] - 附加字段。
   * @returns {Promise<boolean>} 是否成功提交执行。
   */
  const runAdminBatchUserAction = async (userIds, action, extra = {}) => {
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
  };

  /**
   * 管理员导出单个用户完整脱敏数据 JSON。
   * @param {string} userId - 目标用户 ID。
   * @param {string} username - 用户名。
   * @returns {Promise<void>}
   */
  const handleAdminExportSingleUser = async (userId, username) => {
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
  };

  /**
   * 管理员导出「用户数据稽核」中已勾选的卦录数据集 JSON。
   * @returns {Promise<void>}
   */
  const handleAdminExportSelectedReadings = async () => {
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
  };

  /**
   * 管理员批量删除「用户数据稽核」中已勾选的卦录记录。
   * @returns {Promise<void>}
   */
  const handleAdminBatchDeleteReadings = async () => {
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
  };

  /**
   * 按筛选条件拉取全站用户列表与统计指标。
   * @returns {Promise<void>}
   */
  const loadAdminUsers = async () => {
    if (!isCurrentUserAdmin()) return;
    const params = new URLSearchParams();
    const { search, role, status, sortBy } = state.admin.userFilter;
    const pageSize = state.admin.userPageSize || 24;
    const page = Math.max(1, Number(state.admin.userPage || 1));
    if (search.trim()) params.set('search', search.trim());
    if (role) params.set('role', role);
    if (status) params.set('status', status);
    if (sortBy) params.set('sortBy', sortBy);
    params.set('limit', String(pageSize));
    params.set('offset', String((page - 1) * pageSize));
    const res = await apiJson(`/api/admin/users?${params.toString()}`);
    const list = Array.isArray(res) ? res : (Array.isArray(res.items) ? res.items : (Array.isArray(res.users) ? res.users : []));
    state.admin.users = list;
    state.admin.usersTotal = Number.isFinite(res.total) ? res.total : list.length;
    if (page > 1 && list.length === 0 && state.admin.usersTotal > 0) {
      state.admin.userPage = Math.max(1, Math.ceil(state.admin.usersTotal / pageSize));
      return loadAdminUsers();
    }
    renderAdminUsers();
    renderAdminCohortSummary();
    if (state.admin.aiFormScope === 'selected_users') renderAdminAiTargetPicker();
  };

  /**
   * 按选定用户范围、流派、验卦状态与关键词拉取跨用户卦录稽核列表。
   * @returns {Promise<void>}
   */
  const loadAdminReadings = async () => {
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
  };

  /**
   * 按搜索关键词、状态、目标范围与来源拉取管理员定向决策提案与审计日志。
   * @returns {Promise<void>}
   */
  const loadAdminOptimizations = async () => {
    if (!isCurrentUserAdmin()) return;
    const f = state.admin.optFilter;
    const effectiveStatus = f.onlyRollbackable ? 'applied' : f.status;
    const params = new URLSearchParams();
    if (f.search.trim()) params.set('search', f.search.trim());
    if (effectiveStatus) params.set('status', effectiveStatus);
    if (f.targetScope) params.set('targetScope', f.targetScope);
    if (f.analyzerMode) params.set('analyzerMode', f.analyzerMode);
    params.set('limit', '80');

    const res = await apiJson(`/api/admin/strategy/optimizations?${params.toString()}`);
    state.admin.optimizations = Array.isArray(res.items) ? res.items : (Array.isArray(res) ? res : []);
    state.admin.optimizationsTotal = Number.isFinite(res.total) ? res.total : state.admin.optimizations.length;
    state.admin.optimizationsStatusCounts = res.statusCounts || {};
    if (res.globalStrategy) {
      state.admin.globalStrategy = res.globalStrategy;
      if (state.admin.decisionMode === 'manual') syncAdminManualEditor(false);
    }
    renderAdminOptimizations();
  };

  /**
   * 按操作类型、执行状态与关键词拉取全站安全审计日志。
   * @returns {Promise<void>}
   */
  const loadAdminAuditLogs = async () => {
    if (!isCurrentUserAdmin()) return;
    const f = state.admin.auditFilter;
    const pageSize = state.admin.auditPageSize || 50;
    const page = Math.max(1, Number(state.admin.auditPage || 1));
    const params = new URLSearchParams();
    if (f.action) params.set('action', f.action);
    if (f.status) params.set('status', f.status);
    if (f.search.trim()) params.set('search', f.search.trim());
    params.set('limit', String(pageSize));
    params.set('offset', String((page - 1) * pageSize));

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
  };

  /**
   * 导出当前筛选条件下的安全审计日志为 JSON 文件（最多 500 条）。
   * @returns {Promise<void>}
   */
  const handleAdminExportAuditLogs = async () => {
    if (!isCurrentUserAdmin()) return;
    const f = state.admin.auditFilter;
    const params = new URLSearchParams();
    if (f.action) params.set('action', f.action);
    if (f.status) params.set('status', f.status);
    if (f.search.trim()) params.set('search', f.search.trim());
    params.set('limit', '500');
    try {
      const res = await apiJson(`/api/admin/audit-logs?${params.toString()}`);
      const payload = { exportedAt: new Date().toISOString(), filter: f, total: res.total ?? 0, items: res.items || [] };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `易道卷宗-安全审计日志-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      showToast(`已导出 ${payload.items.length} 条审计日志 JSON`);
    } catch (err) {
      showToast(`导出审计日志失败：${err.message}`);
    }
  };

  /**
   * 渲染管理后台「安全审计日志」紧凑表格与语义动作徽章。
   * @param {string} [errorMsg=''] - 可选拉取异常文案。
   * @returns {void}
   */
  const renderAdminAuditLogs = (errorMsg = '') => {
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

    const pagerEl = document.getElementById('admin-audit-pagination');
    if (pagerEl) {
      const pageSize = state.admin.auditPageSize || 50;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const curPage = Math.min(totalPages, Math.max(1, Number(state.admin.auditPage || 1)));
      pagerEl.classList.toggle('is-hidden', totalPages <= 1);
      pagerEl.innerHTML = `<button type="button" class="btn-outline btn-xs" data-audit-page="${curPage - 1}"${curPage <= 1 ? ' disabled' : ''}>上一页</button>`
        + `<span class="box-hint">第 ${curPage} / ${totalPages} 页 · 共 ${total} 条</span>`
        + `<button type="button" class="btn-outline btn-xs" data-audit-page="${curPage + 1}"${curPage >= totalPages ? ' disabled' : ''}>下一页</button>`;
    }
  };

  /**
   * 调用 `GET /api/admin/backup` 导出全站脱敏备份 JSON 快照。
   * @returns {Promise<void>}
   */
  const handleAdminExportBackup = async () => {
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
  };

  /**
   * 渲染管理后台顶部 4 格可点击 Bento KPI 卡片与紧凑系统健康快捷运维条。
   * @returns {void}
   */
  const renderAdminOverview = () => {
    const ov = state.admin.overview || {};
    const totalUsers = ov.totalUsers ?? 0;
    const activeUsers = ov.activeUsersCount ?? ov.activeUsers ?? 0;
    const disabledUsers = ov.disabledUsersCount ?? ov.disabledUsers ?? 0;
    const rejectedUsers = ov.rejectedUsersCount ?? 0;
    const pendingUsers = ov.pendingUsersCount ?? state.admin.reviewsPendingCount ?? 0;
    const totalReadings = ov.totalReadings ?? 0;
    const verifiedReadings = ov.verifiedReadings ?? 0;
    const accText = ov.globalAccuracyRate != null ? `${Math.round(ov.globalAccuracyRate * 100)}%` : '—';
    const verifyCoverage = totalReadings > 0 ? `${Math.round((verifiedReadings / totalReadings) * 100)}%` : '0%';
    const activeInvites = ov.activeInvitesCount ?? state.admin.invitesActiveCount ?? 0;
    const activeSessions = ov.activeSessionsCount ?? 0;
    const regMode = ov.settings?.registrationMode || state.admin.settings?.registrationMode || 'open';
    const regModeLabel = REGISTRATION_POLICY_META[regMode]?.label || regMode;

    const aiPolicy = ov.aiPolicy || state.admin.aiPolicy || { enabled: true, allowUserCustomAi: true, dailyLimitPerUser: 0 };
    const managedAi = ov.managedAi || {};
    const enabledAiCount = managedAi.enabledConfigs ?? state.admin.aiStats?.enabledManagedConfigs ?? 0;
    const totalAiCount = managedAi.totalConfigs ?? state.admin.aiStats?.totalManagedConfigs ?? state.admin.aiConfigs.length;
    const coveredUsers = managedAi.coveredUsers ?? state.admin.aiStats?.coveredByManagedUsers ?? 0;
    const activeUsersForCov = managedAi.activeUsersTotal ?? activeUsers;
    const covPct = activeUsersForCov > 0 ? Math.round((coveredUsers / activeUsersForCov) * 100) : 0;
    const aiCallsToday = managedAi.callsToday ?? state.admin.aiStats?.callsToday ?? 0;
    const aiReady = Boolean(aiPolicy.enabled && enabledAiCount > 0);
    const aiKpiValue = !aiPolicy.enabled
      ? '已暂停'
      : (managedAi.defaultModel || managedAi.defaultConfigName || (enabledAiCount > 0 ? `${enabledAiCount} 通道` : '未配置'));
    const aiKpiSub = !aiPolicy.enabled
      ? `总开关已关闭 · 通道 ${totalAiCount} 个`
      : (enabledAiCount > 0
        ? `启用 ${enabledAiCount}/${totalAiCount} · 覆盖 ${coveredUsers}/${activeUsersForCov} (${covPct}%) · 今日 ${aiCallsToday} 次`
        : '点击前往「AI 下发」配置全站免配 AI →');

    const activeAnnCount = ov.activeAnnouncementsCount ?? state.admin.announcementsActiveCount ?? 0;

    state.admin.reviewsPendingCount = Number(pendingUsers);
    const revBadge = document.getElementById('admin-tab-reviews-badge');
    if (revBadge) {
      revBadge.textContent = String(pendingUsers);
      revBadge.className = `subtab-badge${pendingUsers > 0 ? ' is-alert-badge' : ''}`;
    }
    const invBadge = document.getElementById('admin-tab-invites-badge');
    if (invBadge) invBadge.textContent = String(activeInvites);
    const activeAccessCodes = ov.accessCodesActiveCount ?? state.admin.accessCodesActiveCount ?? 0;
    const acBadge = document.getElementById('admin-tab-access-codes-badge');
    if (acBadge) acBadge.textContent = String(activeAccessCodes);
    const aiBadge = document.getElementById('admin-tab-ai-badge');
    if (aiBadge) {
      aiBadge.textContent = String(enabledAiCount);
      aiBadge.className = `subtab-badge${aiReady ? '' : ' is-alert-badge'}`;
    }
    const annBadge = document.getElementById('admin-tab-announcements-badge');
    if (annBadge) annBadge.textContent = String(activeAnnCount);

    document.getElementById('admin-kpi-grid').innerHTML =
      `<button type="button" class="kpi-card kpi-card-btn" data-admin-kpi-jump="users"><div class="kpi-label">注册用户与在线</div><div class="kpi-value">${escapeHtml(totalUsers)}</div><div class="kpi-sub">活跃 ${escapeHtml(activeUsers)} · 在线会话 ${escapeHtml(activeSessions)} · 禁用 ${escapeHtml(disabledUsers)}${rejectedUsers ? ` · 驳回 ${escapeHtml(rejectedUsers)}` : ''}</div></button>`
      + `<button type="button" class="kpi-card kpi-card-btn${pendingUsers > 0 ? ' is-pending-alert' : ''}" data-admin-kpi-jump="reviews"><div class="kpi-label">待审核申请 · ${escapeHtml(regModeLabel)}</div><div class="kpi-value">${escapeHtml(pendingUsers)}</div><div class="kpi-sub">${pendingUsers > 0 ? '点击前往「审核准入」立即处理 →' : `当前准入模式：${escapeHtml(regModeLabel)} · 无积压`}</div></button>`
      + `<button type="button" class="kpi-card kpi-card-btn${aiReady ? ' is-accent' : ' is-warn-kpi'}" data-admin-kpi-jump="ai"><div class="kpi-label">统一 AI 托管服务</div><div class="kpi-value kpi-value-compact">${escapeHtml(aiKpiValue)}</div><div class="kpi-sub">${escapeHtml(aiKpiSub)}</div></button>`
      + `<button type="button" class="kpi-card kpi-card-btn" data-admin-kpi-jump="data"><div class="kpi-label">全站卦例与准确率</div><div class="kpi-value">${escapeHtml(totalReadings)} <span class="kpi-value-inline">(${escapeHtml(accText)})</span></div><div class="kpi-sub">已验 ${escapeHtml(verifiedReadings)} (${escapeHtml(verifyCoverage)}) · 访问码 ${escapeHtml(activeAccessCodes)} · 邀请 ${escapeHtml(activeInvites)} · 公告 ${escapeHtml(activeAnnCount)}</div></button>`;

    const quickStatusEl = document.getElementById('admin-quick-ops-status');
    if (quickStatusEl) {
      const modeText = state.runtimeMode === 'desktop' ? '桌面模式' : (state.runtimeMode === 'local-app' ? '本机服务' : 'Web 服务');
      const vaultText = ov.vaultActive ? '密钥静态加密库就绪' : '标准密钥加密';
      const aiPolicyText = !aiPolicy.enabled
        ? '托管总开关已关'
        : (aiPolicy.allowUserCustomAi === false ? '强制统一托管' : '托管已开 · 允许自配');
      quickStatusEl.innerHTML =
        `<span class="admin-ops-pill"><span class="status-dot is-online" aria-hidden="true"></span>${escapeHtml(modeText)}</span>`
        + `<span class="admin-ops-pill">${escapeHtml(vaultText)}</span>`
        + `<span class="admin-ops-pill ${aiReady ? 'is-good' : 'is-warn'}">AI：${escapeHtml(aiPolicyText)}${aiPolicy.dailyLimitPerUser > 0 ? ` · 日限 ${escapeHtml(aiPolicy.dailyLimitPerUser)} 次` : ''}</span>`
        + `<span class="admin-ops-pill">生效公告 ${escapeHtml(activeAnnCount)} 条</span>`;
    }
  };

  /**
   * 同步用户管理子页签中的已选状态栏、页签计数以及数据稽核页的用户下拉选项。
   * @returns {void}
   */
  const syncAdminUserSelectionUi = () => {
    const selCount = state.admin.selectedUserIds.length;
    document.getElementById('admin-tab-users-badge').textContent = String(state.admin.usersTotal || state.admin.users.length);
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
  };

  /**
   * 渲染管理后台「用户管理」多选卡片列表及内联「用户详情与数据管理」展开面板。
   * @returns {void}
   */
  const renderAdminUsers = () => {
    syncAdminUserSelectionUi();
    const container = document.getElementById('admin-users-list');
    const me = getActiveUser();
    const selSet = new Set(state.admin.selectedUserIds);

    if (!state.admin.users.length) {
      container.innerHTML = '<div class="folio-box empty-stage" style="grid-column:1/-1;margin:0;"><p class="empty-symbol" aria-hidden="true">䷌</p><h3 class="empty-title">暂无匹配用户</h3><p class="empty-desc">调整上方关键词、角色或状态筛选条件，或点击「+ 新建用户账号」创建新成员。</p><button type="button" class="btn-outline btn-xs btn-admin-reset-user-filters">重置筛选条件</button></div>';
      document.getElementById('admin-users-pagination')?.classList.add('is-hidden');
      return;
    }

    container.innerHTML = state.admin.users.map((u) => {
      const isSel = selSet.has(u.id);
      const isAdminUser = u.role === 'admin';
      const isDisabled = u.status === 'disabled';
      const isPending = u.status === 'pending';
      const isRejected = u.status === 'rejected';
      const stMeta = USER_STATUS_META[u.status] || USER_STATUS_META.active;
      const isSelf = me && me.id === u.id;
      const accStr = u.accuracyRate != null ? `${Math.round(u.accuracyRate * 100)}%` : '—';
      const stratVer = u.activeStrategyVersion ?? 1;
      const onlineSessions = Number(u.activeSessionsCount ?? 0);
      const initial = (u.displayName || u.username || '易').slice(0, 1).toUpperCase();
      const detailOpen = state.admin.expandedDetailUserId === u.id;
      const detailData = detailOpen ? state.admin.userDetailCache[u.id] : null;
      const lastLoginStr = u.lastLoginAt ? String(u.lastLoginAt).slice(0, 16).replace('T', ' ') : '尚未登录';
      const inviteSource = u.inviterName
        ? `由 ${u.inviterName} 邀请`
        : (u.inviteCode ? `邀请码 ${u.inviteCode}` : '自主注册');
      const aiMode = AI_ACCESS_MODE_META[u.aiAccessMode] || AI_ACCESS_MODE_META.none;
      const aiLabel = u.aiEffectiveLabel || aiMode.label;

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
            + (u.registerNote ? `<div><strong>注册说明：</strong>${escapeHtml(u.registerNote)}</div>` : '')
            + `</div>`
            + `<form class="admin-user-edit-form" data-edit-user-id="${escapeHtml(u.id)}">`
            + `<div class="admin-edit-grid">`
            + `<label class="field-group compact-field"><span class="field-label">显示昵称</span><input type="text" name="displayName" class="text-input" maxlength="64" required value="${escapeHtml(u.displayName || u.username)}"></label>`
            + `<label class="field-group compact-field"><span class="field-label">绑定邮箱</span><input type="email" name="email" class="text-input mono-input" maxlength="254" value="${escapeHtml(u.email || '')}" placeholder="留空表示未绑定"></label>`
            + `<label class="field-group compact-field"><span class="field-label">个人简介</span><input type="text" name="bio" class="text-input" maxlength="500" value="${escapeHtml(u.bio || '')}" placeholder="个人简介"></label>`
            + `<label class="field-group compact-field"><span class="field-label">审核/治理备注</span><input type="text" name="reviewNote" class="text-input" maxlength="500" value="${escapeHtml(u.reviewNote || '')}" placeholder="审核或管理备注"></label>`
            + `</div>`
            + `<div class="admin-user-actions">`
            + `<button type="submit" class="btn-primary-sm btn-xs">保存用户资料</button>`
            + `</div>`
            + `</form>`
            + `<div class="admin-detail-sessions-box">`
            + `<div class="admin-detail-subhead"><span>活跃设备会话（${sessions.length} 台）</span>`
            + `<button type="button" class="btn-danger-outline btn-xs btn-admin-user-kick-sessions"${!sessions.length ? ' disabled' : ''}>强踢全部会话</button></div>`
            + (sessions.length
              ? `<div class="admin-detail-sessions-list">${sessions.map((s) => (
                `<div class="admin-detail-session-row">`
                + `<span title="${escapeHtml(s.userAgent || s.deviceLabel || '')}">${escapeHtml(s.deviceLabel || '终端设备')}</span>`
                + `<div class="admin-detail-session-right">`
                + `<span class="mono-text">${escapeHtml(s.ip || '本地')} · ${escapeHtml(String(s.lastSeenAt || s.createdAt || '').slice(0, 16).replace('T', ' '))}</span>`
                + `<button type="button" class="btn-ghost btn-xs btn-admin-user-kick-one-session" data-session-id="${escapeHtml(s.id)}">下线</button>`
                + `</div>`
                + `</div>`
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

      const statusActionsHtml = isPending
        ? `<button type="button" class="btn-primary-sm btn-xs btn-admin-user-approve">通过</button>`
          + `<button type="button" class="btn-danger-outline btn-xs btn-admin-user-reject">驳回</button>`
        : isRejected
          ? `<button type="button" class="btn-primary-sm btn-xs btn-admin-user-approve">重新通过</button>`
            + `<button type="button" class="btn-outline btn-xs btn-admin-user-status"${isSelf ? ' disabled title="不可禁用自身"' : ''}>禁用账号</button>`
          : `<button type="button" class="btn-outline btn-xs btn-admin-user-role"${isSelf ? ' disabled title="不可降权自身"' : ''}>${isAdminUser ? '降为普通' : '升为管理员'}</button>`
            + `<button type="button" class="btn-outline btn-xs btn-admin-user-status"${isSelf ? ' disabled title="不可禁用自身"' : ''}>${isDisabled ? '启用账号' : '禁用账号'}</button>`;

      return `<article class="admin-user-card${isSel ? ' is-selected' : ''}${isDisabled ? ' is-disabled-card' : ''}${detailOpen ? ' is-expanded' : ''}" data-admin-user-id="${escapeHtml(u.id)}">`
        + `<div class="admin-user-card-head">`
        + `<label class="admin-user-check-label">`
        + `<input type="checkbox" class="admin-checkbox admin-user-checkbox" value="${escapeHtml(u.id)}"${isSel ? ' checked' : ''} aria-label="选定用户 ${escapeHtml(u.username)}">`
        + `<span class="admin-user-avatar${isAdminUser ? ' is-admin' : ''}" aria-hidden="true">${renderAvatarMarkup(u, u.displayName || u.username || '易')}</span>`
        + `<div class="admin-user-ident">`
        + `<div class="admin-user-title-row">`
        + `<span class="admin-user-display">${escapeHtml(u.displayName || u.username)}</span>`
        + `<span class="admin-role-badge${isAdminUser ? '' : ' is-user'}">${isAdminUser ? '管理员' : '普通用户'}</span>`
        + `<span class="admin-status-badge ${stMeta.cls}">${stMeta.label}</span>`
        + (onlineSessions > 0 ? `<span class="rule-tag tone-good">在线 ${onlineSessions}</span>` : '')
        + `<span class="rule-tag ${aiMode.cls}" title="当前 AI 接入方式">${escapeHtml(aiLabel)}</span>`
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
        + statusActionsHtml
        + `<button type="button" class="btn-outline btn-xs btn-admin-user-reset-pwd">重置密码</button>`
        + (!isSelf ? `<button type="button" class="btn-ghost btn-xs btn-admin-user-delete">删除</button>` : '')
        + `</div>`
        + detailHtml
        + `</article>`;
    }).join('');

    const pagerEl = document.getElementById('admin-users-pagination');
    if (pagerEl) {
      const pageSize = state.admin.userPageSize || 24;
      const total = state.admin.usersTotal || state.admin.users.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const curPage = Math.min(totalPages, Math.max(1, Number(state.admin.userPage || 1)));
      pagerEl.classList.toggle('is-hidden', totalPages <= 1);
      pagerEl.innerHTML = `<button type="button" class="btn-outline btn-xs" data-user-page="${curPage - 1}"${curPage <= 1 ? ' disabled' : ''}>上一页</button>`
        + `<span class="box-hint">第 ${curPage} / ${totalPages} 页 · 共 ${total} 位用户</span>`
        + `<button type="button" class="btn-outline btn-xs" data-user-page="${curPage + 1}"${curPage >= totalPages ? ' disabled' : ''}>下一页</button>`;
    }
  };

  /**
   * 同步用户数据稽核子页签的已勾选举证计数条与徽章。
   * @returns {void}
   */
  const syncAdminChartSelectionUi = () => {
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
  };

  /**
   * 渲染管理后台「用户数据稽核」跨用户卦录列表。
   * @returns {void}
   */
  const renderAdminReadings = () => {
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
        + `<span class="verify-status-pill is-${escapeHtml(outcome)}">${escapeHtml(OUTCOME_LABELS[outcome] || outcome)}</span>`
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
          ? `<div class="admin-verify-editor">${buildVerifyFormHtml(cid, v, ownerId || 'local', item.mode || '')}</div>`
          : '')
        + `</article>`;
    }).join('');
  };

  /**
   * 渲染管理后台「选定样本决策更新」顶部的样本范围芯片总览与下发目标状态。
   * @returns {void}
   */
  const renderAdminCohortSummary = () => {
    const userMap = new Map(state.admin.users.map((u) => [u.id, u]));
    const usersEl = document.getElementById('admin-cohort-users-chips');
    const chartsEl = document.getElementById('admin-cohort-charts-chips');

    if (!state.admin.selectedUserIds.length) {
      usersEl.innerHTML = '<span class="box-hint">未指定特定用户（全局模板或全站下发可留空；推送至所选用户请点右上角去选用户）</span>';
    } else {
      usersEl.innerHTML = state.admin.selectedUserIds.map((uid) => {
        const u = userMap.get(uid);
        const label = u ? `${u.displayName || u.username} (@${u.username})` : uid;
        return `<span class="admin-cohort-chip">${escapeHtml(label)}<button type="button" class="admin-chip-remove" data-remove-cohort-user="${escapeHtml(uid)}" aria-label="移除用户 ${escapeHtml(label)}">×</button></span>`;
      }).join('');
    }

    if (!state.admin.selectedChartIds.length) {
      chartsEl.innerHTML = '<span class="box-hint">未勾选单条卦录（验卦分析将自动采用所选用户或全站已验样本；手动微调无需样本）</span>';
    } else {
      chartsEl.innerHTML = state.admin.selectedChartIds.map((cid) => {
        const meta = state.admin.selectedChartMeta[cid];
        const title = meta?.benName ? `${cid} · ${meta.benName}` : cid;
        return `<span class="admin-cohort-chip is-chart" title="${escapeHtml(title)}">${escapeHtml(cid)}<button type="button" class="admin-chip-remove" data-remove-cohort-chart="${escapeHtml(cid)}" aria-label="移除卦录 ${escapeHtml(cid)}">×</button></span>`;
      }).join('');
    }

    setAdminTargetScope(state.admin.targetScope);
  };

  /**
   * 渲染管理后台「选定样本决策更新」的提案搜索计数条、提案审阅卡片与一键回退操作。
   * @returns {void}
   */
  const renderAdminOptimizations = () => {
    const runs = state.admin.optimizations || [];
    const f = state.admin.optFilter;
    const counts = state.admin.optimizationsStatusCounts || {};
    const total = state.admin.optimizationsTotal ?? runs.length;
    const pendingCount = counts.proposed ?? runs.filter((r) => r.status === 'proposed').length;
    const appliedCount = counts.applied ?? runs.filter((r) => r.status === 'applied').length;
    const rolledBackCount = counts.rolled_back ?? 0;

    const badgeEl = document.getElementById('admin-tab-decision-badge');
    badgeEl.textContent = String(pendingCount > 0 ? pendingCount : total);
    badgeEl.className = `subtab-badge${pendingCount > 0 ? ' is-partial' : ''}`;

    const summaryEl = document.getElementById('admin-opt-result-summary');
    if (summaryEl) {
      summaryEl.textContent = `匹配 ${total} 条（已下发可撤回 ${appliedCount} · 待审阅 ${pendingCount} · 已回退 ${rolledBackCount}）`;
    }
    const quickBtn = document.getElementById('btn-admin-opt-only-rollbackable');
    if (quickBtn) {
      quickBtn.classList.toggle('is-active', Boolean(f.onlyRollbackable));
      quickBtn.setAttribute('aria-pressed', String(Boolean(f.onlyRollbackable)));
      quickBtn.textContent = `仅看可撤回 (${appliedCount})`;
    }

    const hasFilters = Boolean(f.search.trim() || f.status || f.targetScope || f.analyzerMode || f.onlyRollbackable);
    const listEl = document.getElementById('admin-optimizations-list');
    if (!runs.length) {
      if (hasFilters) {
        listEl.innerHTML =
          `<div class="ai-empty-hint">`
          + `未找到匹配的管理员决策提案。`
          + `<button type="button" class="link-btn btn-admin-opt-reset-inline">重置全部筛选条件</button>`
          + `</div>`;
      } else {
        listEl.innerHTML =
          `<div class="ai-empty-hint">`
          + `尚无管理员定向决策记录。可直接切换上方「手动策略微调（免验卦样本）」自主调参下发，或勾选验卦样本运行智能分析。`
          + `</div>`;
      }
      return;
    }

    const userMap = new Map(state.admin.users.map((u) => [u.id, u]));

    listEl.innerHTML = runs.map((run) => {
      const statusText = run.status === 'rolled_back'
        ? '已回退'
        : run.status === 'applied'
          ? (run.targetScope === 'global_default' ? '默认模板已更新 · 可撤回' : '服务端已下发 · 可撤回')
          : run.status === 'rejected'
            ? '已驳回'
            : '待审阅提案';
      const statusCls = run.status === 'rolled_back'
        ? ''
        : run.status === 'applied'
          ? 'is-accurate'
          : run.status === 'rejected'
            ? 'is-inaccurate'
            : 'is-partial';
      const diffs = Array.isArray(run.diff) ? run.diff : [];
      const evidenceIds = Array.isArray(run.evidenceChartIds)
        ? run.evidenceChartIds
        : (Array.isArray(run.selectedChartIds) ? run.selectedChartIds : []);
      const selectedUserIds = Array.isArray(run.selectedUserIds) ? run.selectedUserIds : [];
      const warnings = Array.isArray(run.warnings) ? run.warnings : (Array.isArray(run.metrics?.warnings) ? run.metrics.warnings : []);
      const isManual = run.analyzerMode === 'manual';
      const modeLabel = ADMIN_PROPOSAL_SOURCE_LABELS[run.analyzerMode] || (run.analyzerMode === 'ai' ? 'AI 智能诊断' : '确定性统计优化器');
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
        : '<p class="box-hint">本次定向决策未触发数值参数调整（当前参数已匹配基线）。</p>';

      const userNames = selectedUserIds.map((uid) => {
        const u = userMap.get(uid);
        return u ? `${u.displayName || u.username} (@${u.username})` : uid;
      });

      return `<article class="opt-run-card is-${escapeHtml(run.status || 'proposed')}" data-admin-run-id="${escapeHtml(run.id)}">`
        + `<div class="opt-run-head">`
        + `<div class="opt-run-head-left">`
        + `<strong>${isManual ? '手动定向决策' : '定向决策提案'} #${escapeHtml(run.id)}</strong>`
        + `<span class="verify-status-pill ${statusCls}">${statusText}</span>`
        + `<span class="school-pill">${escapeHtml(scopeLabel)}</span>`
        + `<span class="cat-pill${isManual ? ' is-manual-pill' : ''}">${escapeHtml(modeLabel)}</span>`
        + `</div>`
        + `<span class="box-hint">${escapeHtml(String(run.createdAt || '').slice(0, 19).replace('T', ' '))}</span>`
        + `</div>`
        + `<div class="admin-opt-meta-strip">`
        + (isManual
          ? `<span><strong>决策来源：</strong>管理员手动策略微调（免验卦样本）</span>`
          : `<span><strong>分析样本：</strong>${escapeHtml(sampleCount)} 条已验卦${escapeHtml(accText)}${escapeHtml(avgScoreText)}</span>`)
        + `<span><strong>提案所选用户：</strong>${userNames.length ? escapeHtml(userNames.join('、')) : '未按用户勾选'}</span>`
        + (operatorText ? `<span><strong>操作管理员：</strong>${escapeHtml(operatorText)}</span>` : '')
        + (Number.isInteger(appliedAffected) ? `<span><strong>下发时更改的已有账号：</strong>${appliedAffected} 位${scopeKey === 'global_default' ? '（仅更新默认模板）' : '（非设备签收数）'}</span>` : '')
        + `</div>`
        + (run.diagnosisMarkdown ? `<div class="md-body" style="margin-bottom:9px;">${renderSafeMarkdown(run.diagnosisMarkdown)}</div>` : '')
        + (run.rationale ? `<p class="box-hint" style="margin:0 0 8px;">核心依据：${escapeHtml(run.rationale)}</p>` : '')
        + diffTableHtml
        + (warnings.length ? `<div class="opt-warnings-box"><strong>安全护栏裁剪提醒：</strong>${warnings.map(escapeHtml).join('；')}</div>` : '')
        + `<div class="opt-actions-row">`
        + `<div class="evidence-id-list">`
        + (isManual
          ? '<span class="box-hint">类型：管理员手动调参记录</span>'
          : `<span class="box-hint">举证样本：</span>`
            + (evidenceIds.length
              ? evidenceIds.map((cid) => `<span class="admin-cohort-chip is-chart">${escapeHtml(cid)}</span>`).join('')
              : '<span class="box-hint">无</span>'))
        + `</div>`
        + (run.status === 'proposed'
          ? `<div class="opt-btn-group">`
            + `<button type="button" class="btn-primary-sm btn-admin-apply-proposal">采纳并下发生效</button>`
            + `<button type="button" class="btn-ghost btn-admin-reject-proposal">驳回提案</button>`
            + `</div>`
          : run.status === 'applied'
            ? '<button type="button" class="btn-danger-outline btn-xs btn-admin-rollback-proposal">撤回本次下发</button>'
            : '')
        + `</div>`
        + `</article>`;
    }).join('');
  };

  /**
   * 处理管理员在「用户管理」中提交新建用户表单。
   * @param {Event} evt - 表单提交事件。
   * @returns {Promise<void>}
   */
  const handleAdminCreateUser = async (evt) => {
    evt.preventDefault();
    const btn = document.getElementById('btn-admin-create-user');
    const msgEl = document.getElementById('admin-create-user-msg');
    const username = document.getElementById('admin-new-username').value.trim();
    const displayName = document.getElementById('admin-new-display-name').value.trim();
    const email = document.getElementById('admin-new-email').value.trim();
    const password = document.getElementById('admin-new-password').value;
    const role = document.getElementById('admin-new-role').value;

    if (!username || password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      msgEl.textContent = '请填写用户名与初始密码（至少 8 位，含字母和数字）';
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
  };

  /**
   * 触发 `POST /api/admin/strategy/optimize` 对选定用户与举证记录执行定向决策优化。
   * @param {boolean} apply - true 表示分析后直接下发生效，false 表示生成提案待管理员审阅。
   * @returns {Promise<void>}
   */
  const runAdminDecisionOptimize = async (apply) => {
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
        statusEl.textContent = res.message || '所选范围内暂无已验卦反馈样本，可切换至「手动策略微调（免验卦样本）」直接配置下发。';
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

      await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminOptimizations(), loadAdminAuditLogs()]);
      if (apply) {
        const currentRes = await apiJson('/api/strategy/current');
        state.activeStrategy = currentRes.strategy || currentRes;
        refreshHeaderStatus();
        syncCastDefaultsFromStrategy({ applyMode: false });
      }
    } catch (err) {
      statusEl.textContent = `定向决策优化失败：${err.message}`;
      showToast(`定向决策优化失败：${err.message}`);
    } finally {
      btnPropose.disabled = false;
      btnApply.disabled = false;
    }
  };

  /**
   * 触发 `POST /api/admin/strategy/manual` 提交管理员手动策略微调（无需验卦样本）。
   * @param {boolean} apply - true 表示直接按目标范围下发，false 表示生成待审阅提案。
   * @returns {Promise<void>}
   */
  const runAdminManualDecision = async (apply) => {
    const ed = ensureAdminManualEditor();
    if (!ed) return;
    const snap = ed.getState();
    const statusEl = document.getElementById('admin-opt-status-msg');
    const targetScope = state.admin.targetScope || 'global_default';
    const userIds = [...state.admin.selectedUserIds];

    if (!snap.hasChanges) {
      statusEl.classList.remove('is-hidden');
      statusEl.textContent = '当前参数与基线完全一致，请先在下方调整至少一项策略参数。';
      showToast('尚未修改任何策略参数');
      return;
    }
    if (targetScope === 'selected_users' && !userIds.length) {
      statusEl.classList.remove('is-hidden');
      statusEl.textContent = '下发范围为「推送至所选用户」时，请先在「用户管理」勾选至少一位目标用户。';
      showToast('请先勾选至少一位目标用户');
      return;
    }

    const name = document.getElementById('admin-manual-name').value.trim() || undefined;
    const changeSummary = document.getElementById('admin-manual-summary').value.trim() || undefined;
    const rationale = document.getElementById('admin-manual-rationale').value.trim() || undefined;
    const btnPropose = document.getElementById('btn-admin-manual-propose');
    const btnApply = document.getElementById('btn-admin-manual-apply');

    btnPropose.disabled = true;
    btnApply.disabled = true;
    statusEl.classList.remove('is-hidden');
    statusEl.textContent = apply ? '正在校验古法铁律并下发管理员手动微调策略…' : '正在生成管理员手动微调提案…';

    try {
      const res = await apiJson('/api/admin/strategy/manual', {
        userIds: userIds.length ? userIds : undefined,
        targetScope,
        patch: snap.patch,
        name,
        changeSummary,
        rationale,
        apply
      });

      document.getElementById('admin-manual-name').value = '';
      document.getElementById('admin-manual-summary').value = '';
      document.getElementById('admin-manual-rationale').value = '';
      adminManualDirty = false;

      const diffLen = Array.isArray(res.run?.diff) ? res.run.diff.length : snap.diff.length;
      if (apply && res.appliedResult) {
        const affected = res.appliedResult.affectedUserCount ?? 0;
        const scopeLabel = ADMIN_SCOPE_META[res.appliedResult.targetScope || targetScope]?.label || targetScope;
        statusEl.textContent = `手动策略微调提案 #${res.run?.id ?? ''} 已按「${scopeLabel}」下发生效（调整 ${diffLen} 项参数，影响已有账号 ${affected} 位），随时可在下方检索撤回。`;
        showToast('管理员手动微调策略已下发生效');
      } else {
        statusEl.textContent = `手动定向决策提案 #${res.run?.id ?? ''} 已生成（调整 ${diffLen} 项参数），请在下方审阅 Diff 后决定采纳下发或驳回。`;
        showToast(`已生成手动定向决策提案 #${res.run?.id ?? ''}`);
      }

      await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminOptimizations(), loadAdminAuditLogs()]);
      syncAdminManualEditor(true);
      if (apply) {
        const currentRes = await apiJson('/api/strategy/current');
        state.activeStrategy = currentRes.strategy || currentRes;
        refreshHeaderStatus();
        syncCastDefaultsFromStrategy({ applyMode: false });
      }
    } catch (err) {
      statusEl.textContent = `手动定向决策失败：${err.message}`;
      showToast(`手动定向决策失败：${err.message}`);
    } finally {
      const latest = ed.getState();
      btnPropose.disabled = !latest.hasChanges;
      btnApply.disabled = !latest.hasChanges;
    }
  };

  /**
   * 渲染「AI 下发」表单中的服务商一键预设、上下文窗口与思考深度芯片，并同步选中态。
   * @returns {void}
   */
  const syncAdminAiFormControls = () => {
    const presets = (state.meta.providerPresets || FALLBACK_PROVIDER_PRESETS)
      .filter((p) => (p.id || p.provider) !== 'local-rule');
    const aiPresets = state.meta.aiPresets || DEFAULT_AI_PRESETS;
    const ctxList = aiPresets.contextWindows || DEFAULT_AI_PRESETS.contextWindows;
    const reasonList = aiPresets.reasoningEfforts || DEFAULT_AI_PRESETS.reasoningEfforts;

    const presetBar = document.getElementById('admin-ai-preset-bar');
    if (presetBar && !presetBar.childElementCount) {
      presetBar.innerHTML = presets.map((p) => (
        `<button type="button" class="preset-chip" data-admin-ai-preset="${escapeHtml(p.id || p.provider)}">${escapeHtml(p.label || p.name || p.id)}</button>`
      )).join('');
    }
    const ctxBar = document.getElementById('admin-ai-ctx-presets');
    if (ctxBar && !ctxBar.childElementCount) {
      ctxBar.innerHTML = ctxList.map((item) => (
        `<button type="button" class="param-chip" data-admin-ai-ctx="${item.tokens}" title="${escapeHtml(item.note || '')}">${escapeHtml(item.label)}</button>`
      )).join('');
    }
    const reasonBar = document.getElementById('admin-ai-reasoning-presets');
    if (reasonBar && !reasonBar.childElementCount) {
      reasonBar.innerHTML = reasonList.map((item) => (
        `<button type="button" class="param-chip is-text-chip" data-admin-ai-reasoning="${escapeHtml(item.id)}" title="${escapeHtml(item.note || '')}">${escapeHtml(item.label)}</button>`
      )).join('');
    }

    const ctxVal = Number.parseInt(document.getElementById('admin-ai-cfg-context-window').value, 10) || 1048576;
    const reasoning = state.admin.aiFormReasoning || 'auto';
    const providerVal = document.getElementById('admin-ai-cfg-provider').value;
    const modelVal = document.getElementById('admin-ai-cfg-model').value.trim();

    document.getElementById('admin-ai-ctx-badge').textContent = formatTokenShort(ctxVal);
    document.querySelectorAll('#admin-ai-ctx-presets [data-admin-ai-ctx]').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.adminAiCtx) === ctxVal);
    });

    const reasonObj = reasonList.find((r) => r.id === reasoning);
    document.getElementById('admin-ai-reasoning-badge').textContent = reasonObj ? reasonObj.label : (REASONING_LABELS[reasoning] || 'auto');
    document.getElementById('admin-ai-reasoning-note').textContent = reasonObj?.note || '遵循模型默认推理策略；不兼容该字段的上游接口将自动优雅降级。';
    document.querySelectorAll('#admin-ai-reasoning-presets [data-admin-ai-reasoning]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.adminAiReasoning === reasoning);
    });
    document.querySelectorAll('#admin-ai-preset-bar [data-admin-ai-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.adminAiPreset === providerVal);
    });

    const preset = presets.find((p) => (p.id || p.provider) === providerVal);
    const recModels = Array.isArray(preset?.recommendedModels) ? preset.recommendedModels : [];
    const recEl = document.getElementById('admin-ai-recommended-models');
    const recKey = `${providerVal}|${recModels.join(',')}`;
    if (recEl.dataset.recKey !== recKey) {
      recEl.dataset.recKey = recKey;
      recEl.innerHTML = recModels.length
        ? `<span class="scenario-prefix">推荐模型：</span>`
          + recModels.map((m) => (
            `<button type="button" class="model-chip${m === modelVal ? ' is-active' : ''}" data-admin-ai-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`
          )).join('')
        : '';
    } else {
      recEl.querySelectorAll('[data-admin-ai-pick-model]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.adminAiPickModel === modelVal);
      });
    }
    document.querySelectorAll('#admin-ai-fetched-models-list [data-admin-ai-pick-model]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.adminAiPickModel === modelVal);
    });
  };

  /**
   * 渲染「AI 下发」表单已拉取的在线模型筛选列表。
   * @returns {void}
   */
  const renderAdminAiFetchedModels = () => {
    const panel = document.getElementById('admin-ai-fetched-models-panel');
    const list = state.admin.aiFetchedModels || [];
    if (!list.length) {
      panel.classList.add('is-hidden');
      return;
    }
    panel.classList.remove('is-hidden');
    const q = (state.admin.aiFetchedModelsFilter || '').trim().toLowerCase();
    const filtered = q ? list.filter((m) => m.toLowerCase().includes(q)) : list;
    const curModel = document.getElementById('admin-ai-cfg-model').value.trim();
    document.getElementById('admin-ai-fetched-models-count').textContent = `${filtered.length} / ${list.length} 个`;
    document.getElementById('admin-ai-fetched-models-list').innerHTML = filtered.length
      ? filtered.map((m) => (
        `<button type="button" class="model-chip${m === curModel ? ' is-active' : ''}" data-admin-ai-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`
      )).join('')
      : '<span class="box-hint">无匹配模型名称</span>';
  };

  /**
   * 渲染托管 AI 定向下发的目标用户芯片与可检索勾选清单。
   * @returns {void}
   */
  const renderAdminAiTargetPicker = () => {
    const targetIds = state.admin.aiFormTargetUserIds || [];
    const targetSet = new Set(targetIds);
    const userMap = new Map(state.admin.users.map((u) => [u.id, u]));

    document.getElementById('admin-ai-target-users-count').textContent = `已选 ${targetIds.length} 人`;
    const chipsEl = document.getElementById('admin-ai-target-users-chips');
    chipsEl.innerHTML = targetIds.length
      ? targetIds.map((uid) => {
        const u = userMap.get(uid);
        const label = u ? `${u.displayName || u.username} (@${u.username})` : uid;
        return `<span class="admin-cohort-chip">${escapeHtml(label)}<button type="button" class="admin-chip-remove" data-admin-ai-rm-user="${escapeHtml(uid)}" aria-label="移除定向用户 ${escapeHtml(label)}">×</button></span>`;
      }).join('')
      : '<span class="box-hint">尚未选择定向用户，请从下方勾选或点击「带入用户页已选」。</span>';

    const q = (state.admin.aiUserPickerSearch || '').trim().toLowerCase();
    const candidates = state.admin.users.filter((u) => {
      if (!q) return true;
      return `${u.username || ''} ${u.displayName || ''} ${u.email || ''}`.toLowerCase().includes(q);
    });
    const listEl = document.getElementById('admin-ai-target-users-list');
    if (!candidates.length) {
      listEl.innerHTML = '<div class="box-hint">暂无匹配用户</div>';
      return;
    }
    listEl.innerHTML = candidates.map((u) => {
      const checked = targetSet.has(u.id);
      return `<label class="admin-ai-user-option${checked ? ' is-picked' : ''}">`
        + `<input type="checkbox" class="admin-checkbox admin-ai-target-checkbox" value="${escapeHtml(u.id)}"${checked ? ' checked' : ''}>`
        + `<span class="admin-ai-user-opt-name">${escapeHtml(u.displayName || u.username)}</span>`
        + `<span class="admin-ai-user-opt-sub">@${escapeHtml(u.username)}</span>`
        + `<span class="admin-role-badge${u.role === 'admin' ? '' : ' is-user'}">${u.role === 'admin' ? '管' : '用户'}</span>`
        + `</label>`;
    }).join('');
  };

  /**
   * 切换托管 AI 表单的下发范围（全员共享 / 定向用户 / 仅管理员）。
   * @param {'all_users'|'selected_users'|'admins_only'} scope - 目标下发范围。
   * @returns {void}
   */
  const setAdminAiScope = (scope) => {
    const nextScope = ADMIN_AI_SCOPE_META[scope] ? scope : 'all_users';
    state.admin.aiFormScope = nextScope;
    document.querySelectorAll('[data-admin-ai-scope]').forEach((btn) => {
      const active = btn.dataset.adminAiScope === nextScope;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    document.getElementById('admin-ai-scope-desc').textContent = ADMIN_AI_SCOPE_META[nextScope].desc;
    const pickerWrap = document.getElementById('admin-ai-target-users-wrap');
    pickerWrap.classList.toggle('is-hidden', nextScope !== 'selected_users');
    if (nextScope === 'selected_users') renderAdminAiTargetPicker();
  };

  /**
   * 根据服务商预设一键填充管理员托管 AI 表单。
   * @param {string} presetId - 服务商预设 ID。
   * @returns {void}
   */
  const applyAdminAiPreset = (presetId) => {
    const presets = state.meta.providerPresets || FALLBACK_PROVIDER_PRESETS;
    const preset = presets.find((p) => (p.id || p.provider) === presetId);
    if (!preset) return;
    const label = preset.label || preset.name || presetId;
    document.getElementById('admin-ai-cfg-id').value = '';
    document.getElementById('admin-ai-form-heading').textContent = `新增托管 AI 通道 · ${label}`;
    document.getElementById('admin-ai-cfg-name').value = `${label} 统一托管`;
    document.getElementById('admin-ai-cfg-provider').value = preset.provider || preset.id;
    document.getElementById('admin-ai-cfg-baseurl').value = preset.baseUrl || '';
    document.getElementById('admin-ai-cfg-model').value = preset.defaultModel || preset.model || '';
    document.getElementById('admin-ai-cfg-context-window').value = String(preset.defaultContextWindow ?? 1048576);
    state.admin.aiFormReasoning = preset.defaultReasoningEffort || 'auto';
    const keyInput = document.getElementById('admin-ai-cfg-apikey');
    keyInput.value = '';
    keyInput.placeholder = preset.id === 'ollama' ? '本地 Ollama 可留空' : '请输入服务端托管 API Key';
    document.getElementById('admin-ai-cfg-enabled').checked = true;
    document.getElementById('admin-ai-cfg-active').checked = true;
    document.getElementById('admin-ai-test-result').classList.add('is-hidden');
    state.admin.aiFetchedModels = [];
    state.admin.aiFetchedModelsFilter = '';
    document.getElementById('admin-ai-fetched-models-filter').value = '';
    renderAdminAiFetchedModels();
    syncAdminAiFormControls();
  };

  /**
   * 重置管理员托管 AI 配置表单为新建状态。
   * @returns {void}
   */
  const resetAdminAiForm = () => {
    document.getElementById('admin-ai-config-form').reset();
    document.getElementById('admin-ai-cfg-id').value = '';
    document.getElementById('admin-ai-form-heading').textContent = '新增托管 AI 通道';
    document.getElementById('admin-ai-cfg-context-window').value = '1048576';
    document.getElementById('admin-ai-cfg-apikey').placeholder = 'sk-...';
    document.getElementById('admin-ai-cfg-enabled').checked = true;
    document.getElementById('admin-ai-cfg-active').checked = true;
    document.getElementById('admin-ai-test-result').classList.add('is-hidden');
    state.admin.aiFormReasoning = 'auto';
    state.admin.aiFormTargetUserIds = [];
    state.admin.aiFetchedModels = [];
    state.admin.aiFetchedModelsFilter = '';
    document.getElementById('admin-ai-fetched-models-filter').value = '';
    setAdminAiScope('all_users');
    renderAdminAiFetchedModels();
    syncAdminAiFormControls();
  };

  /**
   * 将指定托管 AI 配置回填至管理表单以便编辑（密钥栏保持空白并提示掩码）。
   * @param {object} cfg - 托管 AI 配置记录。
   * @returns {void}
   */
  const populateAdminAiForm = (cfg) => {
    document.getElementById('admin-ai-cfg-id').value = String(cfg.id);
    document.getElementById('admin-ai-form-heading').textContent = `编辑托管通道 · ${cfg.name}`;
    document.getElementById('admin-ai-cfg-name').value = cfg.name || '';
    document.getElementById('admin-ai-cfg-provider').value = cfg.provider || 'custom';
    document.getElementById('admin-ai-cfg-baseurl').value = cfg.baseUrl || '';
    const keyInput = document.getElementById('admin-ai-cfg-apikey');
    keyInput.value = '';
    keyInput.placeholder = cfg.apiKey
      ? `已加密存库：${cfg.apiKey}（留空则保留原密文）`
      : (cfg.hasApiKey ? '已加密存库（留空则保留原密文）' : '未配置密钥');
    document.getElementById('admin-ai-cfg-model').value = cfg.model || '';
    document.getElementById('admin-ai-cfg-context-window').value = String(cfg.contextWindow ?? 1048576);
    document.getElementById('admin-ai-cfg-desc').value = cfg.description || '';
    document.getElementById('admin-ai-cfg-enabled').checked = cfg.enabled !== false;
    document.getElementById('admin-ai-cfg-active').checked = Boolean(cfg.isActive);
    document.getElementById('admin-ai-test-result').classList.add('is-hidden');
    state.admin.aiFormReasoning = cfg.reasoningEffort || 'auto';
    state.admin.aiFormTargetUserIds = Array.isArray(cfg.targetUserIds) ? [...cfg.targetUserIds] : [];
    state.admin.aiFetchedModels = [];
    state.admin.aiFetchedModelsFilter = '';
    document.getElementById('admin-ai-fetched-models-filter').value = '';
    setAdminAiScope(cfg.distributionScope || 'all_users');
    renderAdminAiFetchedModels();
    syncAdminAiFormControls();
    document.getElementById('admin-ai-form-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  /**
   * 将 `state.admin.aiPolicy` 同步至托管策略与配额控件。
   * @returns {void}
   */
  const renderAdminAiPolicy = () => {
    const p = state.admin.aiPolicy;
    if (!p) return;
    document.getElementById('admin-ai-policy-enabled').checked = Boolean(p.enabled);
    document.getElementById('admin-ai-policy-allow-custom').checked = p.allowUserCustomAi !== false;
    document.getElementById('admin-ai-policy-daily-limit').value = String(p.dailyLimitPerUser ?? 0);
  };

  /**
   * 渲染「AI 下发」覆盖率进度条与 4 格统计指标。
   * @returns {void}
   */
  const renderAdminAiStats = () => {
    const st = state.admin.aiStats || {};
    const totalActive = Number(st.activeUsersTotal ?? 0);
    const covered = Number(st.coveredByManagedUsers ?? 0);
    const personal = Number(st.usingPersonalAiUsers ?? 0);
    const uncovered = Number(st.uncoveredUsers ?? Math.max(0, totalActive - covered - personal));
    const covPct = totalActive > 0 ? Math.min(100, Math.round((covered / totalActive) * 100)) : 0;
    const errRate = st.errorRate7d != null ? `${Math.round(Number(st.errorRate7d) * 100)}%` : '0%';
    const avgMs = st.avgLatencyMs7d != null && st.avgLatencyMs7d > 0 ? `${Math.round(Number(st.avgLatencyMs7d))} ms` : '—';

    document.getElementById('admin-ai-coverage-pct').textContent = `托管覆盖 ${covPct}%`;
    document.getElementById('admin-ai-coverage-text').textContent = `托管覆盖活跃用户 ${covered} / ${totalActive} 位`;
    document.getElementById('admin-ai-coverage-sub').textContent = `自配 ${personal} 位 · 未覆盖 ${uncovered} 位`;
    document.getElementById('admin-ai-coverage-fill').style.width = `${covPct}%`;

    document.getElementById('admin-ai-stats-grid').innerHTML =
      `<div class="admin-ai-stat-cell"><span class="admin-metric-k">启用 / 健康通道</span><span class="admin-metric-v">${escapeHtml(st.enabledManagedConfigs ?? 0)} / ${escapeHtml(st.healthyManagedConfigs ?? 0)}</span></div>`
      + `<div class="admin-ai-stat-cell"><span class="admin-metric-k">今日 / 7日调用</span><span class="admin-metric-v">${escapeHtml(st.callsToday ?? 0)} / ${escapeHtml(st.calls7d ?? 0)}</span></div>`
      + `<div class="admin-ai-stat-cell"><span class="admin-metric-k">今日活跃调用人</span><span class="admin-metric-v">${escapeHtml(st.activeUsersToday ?? 0)} 位</span></div>`
      + `<div class="admin-ai-stat-cell"><span class="admin-metric-k">7日均耗时 / 错误率</span><span class="admin-metric-v">${escapeHtml(avgMs)} · ${escapeHtml(errRate)}</span></div>`;
  };

  /**
   * 渲染管理员托管 AI 通道列表卡片。
   * @returns {void}
   */
  const renderAdminAiConfigs = () => {
    const items = state.admin.aiConfigs || [];
    const enabledCount = items.filter((c) => c.enabled !== false).length;
    document.getElementById('admin-tab-ai-badge').textContent = String(enabledCount);
    document.getElementById('admin-ai-list-summary').textContent = `共 ${items.length} 条通道（已启用 ${enabledCount} 条）`;
    const listEl = document.getElementById('admin-ai-configs-list');

    if (!items.length) {
      listEl.innerHTML = '<div class="folio-box empty-stage" style="grid-column:1/-1;margin:0;"><p class="empty-symbol" aria-hidden="true">䷝</p><h3 class="empty-title">尚未配置统一托管 AI 通道</h3><p class="empty-desc">在上方选择服务商预设并填入 API Key，保存后普通用户即可免配置直接使用 AI 解卦。</p></div>';
      return;
    }

    listEl.innerHTML = items.map((cfg) => {
      const enabled = cfg.enabled !== false;
      const scopeMeta = ADMIN_AI_SCOPE_META[cfg.distributionScope] || ADMIN_AI_SCOPE_META.all_users;
      const targetUsers = Array.isArray(cfg.targetUsers) ? cfg.targetUsers : [];
      const targetIds = Array.isArray(cfg.targetUserIds) ? cfg.targetUserIds : [];
      const scopeLabel = cfg.distributionScope === 'selected_users'
        ? `${scopeMeta.label} (${targetUsers.length || targetIds.length} 人)`
        : scopeMeta.label;
      const ctxShort = formatTokenShort(cfg.contextWindow ?? 1048576);
      const reasonLbl = REASONING_LABELS[cfg.reasoningEffort || 'auto'] || 'auto';

      let healthBadge = '<span class="rule-tag">尚未探测</span>';
      if (cfg.lastTestedAt) {
        const testedTime = String(cfg.lastTestedAt).slice(5, 16).replace('T', ' ');
        if (cfg.lastTestOk === true || cfg.lastTestOk === 1) {
          healthBadge = `<span class="rule-tag tone-good" title="最近探测：${escapeHtml(testedTime)}">连通正常 · ${escapeHtml(cfg.lastTestLatencyMs ?? 0)} ms</span>`;
        } else {
          healthBadge = `<span class="rule-tag tone-danger" title="${escapeHtml(cfg.lastTestError || '连通异常')}">探测失败 (${escapeHtml(testedTime)})</span>`;
        }
      }

      return `<article class="admin-ai-card${cfg.isActive && enabled ? ' is-default-channel' : ''}${!enabled ? ' is-disabled-card' : ''}" data-admin-ai-id="${escapeHtml(cfg.id)}">`
        + `<div class="admin-ai-card-head">`
        + `<div class="admin-ai-card-title-row">`
        + `<strong class="admin-ai-card-name">${escapeHtml(cfg.name)}</strong>`
        + (cfg.isActive ? '<span class="verify-status-pill is-accurate">默认通道</span>' : '')
        + `<span class="admin-status-badge ${enabled ? 'is-active' : 'is-disabled'}">${enabled ? '已启用' : '已停用'}</span>`
        + `<span class="rule-tag ${scopeMeta.tone}">${escapeHtml(scopeLabel)}</span>`
        + (cfg.encryptedAtRest ? '<span class="rule-tag tone-info">密文存库</span>' : '')
        + `</div>`
        + `<div class="admin-ai-card-health">${healthBadge}</div>`
        + `</div>`
        + `<div class="admin-ai-card-meta">`
        + `<span><strong>服务商：</strong>${escapeHtml(cfg.provider)}</span>`
        + `<span><strong>模型：</strong><code>${escapeHtml(cfg.model)}</code></span>`
        + `<span><strong>窗口 / 思考：</strong>${escapeHtml(ctxShort)} · ${escapeHtml(reasonLbl)}</span>`
        + `<span><strong>调用：</strong>今日 ${escapeHtml(cfg.usageToday ?? 0)} 次 · 7日 ${escapeHtml(cfg.usage7d ?? 0)} 次</span>`
        + `</div>`
        + `<div class="admin-ai-card-secret-line">`
        + `<span>基址：<code>${escapeHtml(cfg.baseUrl || '（默认/本地）')}</code></span>`
        + `<span>密钥：<code>${escapeHtml(cfg.apiKey || (cfg.hasApiKey ? '已加密存库' : '未配置'))}</code></span>`
        + `</div>`
        + (cfg.description ? `<p class="admin-ai-card-desc">${escapeHtml(cfg.description)}</p>` : '')
        + (cfg.lastTestError && !cfg.lastTestOk ? `<div class="admin-ai-card-err">最近错误：${escapeHtml(cfg.lastTestError)}</div>` : '')
        + (cfg.distributionScope === 'selected_users' && targetUsers.length
          ? `<div class="admin-invite-usages"><span class="box-hint">定向目标：</span>${targetUsers.map((u) => `<span class="admin-cohort-chip">${escapeHtml(u.displayName || u.username)} (@${escapeHtml(u.username)})</span>`).join('')}</div>`
          : '')
        + `<div class="admin-user-actions">`
        + `<button type="button" class="btn-outline btn-xs btn-admin-ai-test-one">测试连通</button>`
        + (!cfg.isActive ? `<button type="button" class="btn-primary-sm btn-xs btn-admin-ai-activate">设为默认</button>` : '')
        + `<button type="button" class="btn-outline btn-xs btn-admin-ai-toggle">${enabled ? '停用' : '启用'}</button>`
        + `<button type="button" class="btn-outline btn-xs btn-admin-ai-edit">编辑</button>`
        + `<button type="button" class="btn-ghost btn-xs btn-admin-ai-delete">删除</button>`
        + `</div>`
        + `</article>`;
    }).join('');
  };

  /**
   * 拉取托管 AI 通道列表、策略配额与统计指标（对接 `GET /api/admin/ai/configs`）。
   * @returns {Promise<void>}
   */
  const loadAdminAiConfigs = async () => {
    if (!isCurrentUserAdmin()) return;
    try {
      const res = await apiJson('/api/admin/ai/configs');
      state.admin.aiConfigs = Array.isArray(res.items) ? res.items : (Array.isArray(res.configs) ? res.configs : []);
      if (res.policy) state.admin.aiPolicy = res.policy;
      if (res.stats) state.admin.aiStats = res.stats;
      syncAdminAiFormControls();
      renderAdminAiPolicy();
      renderAdminAiStats();
      renderAdminAiConfigs();
      if (state.admin.aiFormScope === 'selected_users') renderAdminAiTargetPicker();
    } catch (err) {
      showToast(`读取托管 AI 列表失败：${err.message}`);
    }
  };

  /**
   * 保存托管 AI 分发策略与配额（对接 `PUT /api/admin/ai/policy`）。
   * @returns {Promise<void>}
   */
  const handleAdminSaveAiPolicy = async () => {
    const btn = document.getElementById('btn-admin-save-ai-policy');
    const msgEl = document.getElementById('admin-ai-policy-msg');
    const limitVal = Math.max(0, Math.min(10000, Number.parseInt(document.getElementById('admin-ai-policy-daily-limit').value, 10) || 0));
    const payload = {
      enabled: document.getElementById('admin-ai-policy-enabled').checked,
      allowUserCustomAi: document.getElementById('admin-ai-policy-allow-custom').checked,
      dailyLimitPerUser: limitVal
    };
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const res = await apiJson('/api/admin/ai/policy', payload, 'PUT');
      state.admin.aiPolicy = res.policy || payload;
      if (res.stats) state.admin.aiStats = res.stats;
      renderAdminAiPolicy();
      renderAdminAiStats();
      msgEl.textContent = '托管策略已生效';
      showToast('统一 AI 托管策略已更新');
      await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminAuditLogs(), loadAiConfigs().catch(() => {})]);
    } catch (err) {
      msgEl.textContent = `保存失败：${err.message}`;
      showToast(`保存托管策略失败：${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '保存策略';
    }
  };

  /**
   * 提交新增或编辑托管 AI 通道配置（对接 `POST /api/admin/ai/configs`）。
   * @param {Event} evt - 表单提交事件。
   * @returns {Promise<void>}
   */
  const handleAdminAiSubmit = async (evt) => {
    evt.preventDefault();
    const scope = state.admin.aiFormScope || 'all_users';
    const targetUserIds = scope === 'selected_users' ? [...state.admin.aiFormTargetUserIds] : [];
    if (scope === 'selected_users' && !targetUserIds.length) {
      showToast('定向下发必须至少选择 1 位目标用户');
      return;
    }
    const idVal = document.getElementById('admin-ai-cfg-id').value;
    const ctxVal = Number.parseInt(document.getElementById('admin-ai-cfg-context-window').value, 10);
    const payload = {
      id: idVal ? Number(idVal) : undefined,
      name: document.getElementById('admin-ai-cfg-name').value.trim(),
      provider: document.getElementById('admin-ai-cfg-provider').value,
      baseUrl: document.getElementById('admin-ai-cfg-baseurl').value.trim(),
      apiKey: document.getElementById('admin-ai-cfg-apikey').value.trim() || undefined,
      model: document.getElementById('admin-ai-cfg-model').value.trim(),
      contextWindow: Number.isFinite(ctxVal) && ctxVal >= 4096 ? ctxVal : 1048576,
      reasoningEffort: state.admin.aiFormReasoning || 'auto',
      distributionScope: scope,
      targetUserIds,
      description: document.getElementById('admin-ai-cfg-desc').value.trim(),
      enabled: document.getElementById('admin-ai-cfg-enabled').checked,
      isActive: document.getElementById('admin-ai-cfg-active').checked
    };

    const btn = document.getElementById('btn-admin-ai-save');
    btn.disabled = true;
    btn.textContent = '保存下发中…';
    try {
      const res = await apiJson('/api/admin/ai/configs', payload);
      if (Array.isArray(res.items)) state.admin.aiConfigs = res.items;
      if (res.policy) state.admin.aiPolicy = res.policy;
      if (res.stats) state.admin.aiStats = res.stats;
      if (res.config?.id) populateAdminAiForm(res.config);
      renderAdminAiPolicy();
      renderAdminAiStats();
      renderAdminAiConfigs();
      showToast(`托管 AI 通道「${payload.name}」已保存并生效`);
      await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminAuditLogs(), loadAiConfigs().catch(() => {})]);
    } catch (err) {
      showToast(`保存托管 AI 通道失败：${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '保存并下发通道';
    }
  };

  /**
   * 探测管理表单草稿的托管 AI 连通性（对接 `POST /api/admin/ai/test`）。
   * @returns {Promise<void>}
   */
  const handleAdminAiTestDraft = async () => {
    const btn = document.getElementById('btn-admin-ai-test-draft');
    const resultEl = document.getElementById('admin-ai-test-result');
    resultEl.className = 'ai-test-result';
    resultEl.textContent = '正在探测托管通道连通性…';
    const idVal = document.getElementById('admin-ai-cfg-id').value;
    const ctxVal = Number.parseInt(document.getElementById('admin-ai-cfg-context-window').value, 10);
    const payload = {
      id: idVal ? Number(idVal) : undefined,
      name: document.getElementById('admin-ai-cfg-name').value.trim() || undefined,
      provider: document.getElementById('admin-ai-cfg-provider').value,
      baseUrl: document.getElementById('admin-ai-cfg-baseurl').value.trim(),
      apiKey: document.getElementById('admin-ai-cfg-apikey').value.trim() || undefined,
      model: document.getElementById('admin-ai-cfg-model').value.trim(),
      contextWindow: Number.isFinite(ctxVal) ? ctxVal : 1048576,
      reasoningEffort: state.admin.aiFormReasoning || 'auto'
    };

    btn.disabled = true;
    btn.textContent = '探测中…';
    try {
      const res = await apiJson('/api/admin/ai/test', payload);
      if (res.ok) {
        resultEl.className = 'ai-test-result is-ok';
        resultEl.textContent = `连通成功（${res.latencyMs ?? 0} ms）· 模型：${res.model || payload.model} · 回执：${res.reply || 'OK'}`;
      } else {
        resultEl.className = 'ai-test-result is-err';
        resultEl.textContent = `连通失败（${res.latencyMs ?? 0} ms）：${res.error || '请检查基址、模型标识与 API Key'}`;
      }
    } catch (err) {
      resultEl.className = 'ai-test-result is-err';
      resultEl.textContent = `探测异常：${err.message}`;
    } finally {
      btn.disabled = false;
      btn.textContent = '测试连通性';
    }
  };

  /**
   * 管理员在线拉取托管 AI 上游可用模型列表（对接 `POST /api/admin/ai/models`）。
   * @returns {Promise<void>}
   */
  const handleAdminAiFetchModels = async () => {
    const btn = document.getElementById('btn-admin-ai-fetch-models');
    const idVal = document.getElementById('admin-ai-cfg-id').value;
    btn.disabled = true;
    btn.textContent = '拉取中…';
    try {
      const res = await apiJson('/api/admin/ai/models', {
        id: idVal ? Number(idVal) : undefined,
        provider: document.getElementById('admin-ai-cfg-provider').value,
        baseUrl: document.getElementById('admin-ai-cfg-baseurl').value.trim(),
        apiKey: document.getElementById('admin-ai-cfg-apikey').value.trim() || undefined
      });
      const list = Array.isArray(res.models) ? res.models : [];
      state.admin.aiFetchedModels = list;
      state.admin.aiFetchedModelsFilter = '';
      document.getElementById('admin-ai-fetched-models-filter').value = '';
      renderAdminAiFetchedModels();
      showToast(list.length
        ? `已拉取 ${list.length} 个可用模型（${res.source === 'remote' ? '在线接口' : '预设推荐'}）`
        : (res.error || '未拉取到模型列表，请检查 Base URL 与 API Key'));
    } catch (err) {
      showToast(`拉取模型列表失败：${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '拉取列表';
    }
  };

  /**
   * 渲染「系统公告」表单实时横幅预览与字符计数。
   * @returns {void}
   */
  const renderAdminAnnLivePreview = () => {
    const title = document.getElementById('admin-ann-title').value.trim();
    const content = document.getElementById('admin-ann-content').value.trim();
    const level = document.getElementById('admin-ann-level').value || 'info';
    const pinned = document.getElementById('admin-ann-pinned').checked;
    const dismissible = document.getElementById('admin-ann-dismissible').checked;
    const meta = ANN_LEVEL_META[level] || ANN_LEVEL_META.info;
    document.getElementById('admin-ann-char-count').textContent = `${content.length} / 600`;

    document.getElementById('admin-ann-live-preview').innerHTML =
      `<div class="site-ann-banner is-level-${escapeHtml(level)}${pinned ? ' is-pinned' : ''}">`
      + `<div class="site-ann-main">`
      + `<span class="site-ann-badge">${pinned ? '置顶 · ' : ''}${escapeHtml(meta.label)}</span>`
      + `<div class="site-ann-copy">`
      + (title ? `<strong class="site-ann-title">${escapeHtml(title)}</strong>` : '')
      + `<span class="site-ann-text">${escapeHtml(content || '在此输入公告正文，系统将实时预览用户端顶部横幅呈现效果。')}</span>`
      + `</div>`
      + `</div>`
      + (dismissible ? '<span class="site-ann-close-demo" aria-hidden="true">×</span>' : '<span class="box-hint" style="white-space:nowrap;">不可关闭</span>')
      + `</div>`;
  };

  /**
   * 重置「系统公告」编辑表单为新建状态。
   * @returns {void}
   */
  const resetAdminAnnForm = () => {
    document.getElementById('admin-ann-form').reset();
    document.getElementById('admin-ann-id').value = '';
    document.getElementById('admin-ann-form-heading').textContent = '发布系统公告';
    document.getElementById('btn-admin-ann-save').textContent = '发布系统公告';
    document.getElementById('admin-ann-enabled').checked = true;
    document.getElementById('admin-ann-pinned').checked = false;
    document.getElementById('admin-ann-dismissible').checked = true;
    renderAdminAnnLivePreview();
  };

  /**
   * 回填既有系统公告至编辑表单。
   * @param {object} ann - 公告记录对象。
   * @returns {void}
   */
  const populateAdminAnnForm = (ann) => {
    document.getElementById('admin-ann-id').value = String(ann.id);
    document.getElementById('admin-ann-form-heading').textContent = `编辑公告 · ${ann.title || ann.id}`;
    document.getElementById('btn-admin-ann-save').textContent = '保存公告修改';
    document.getElementById('admin-ann-title').value = ann.title || '';
    document.getElementById('admin-ann-level').value = ann.level || 'info';
    document.getElementById('admin-ann-audience').value = ann.audience || 'all';
    document.getElementById('admin-ann-content').value = ann.content || '';
    document.getElementById('admin-ann-starts-at').value = toLocalDatetimeInputValue(ann.startsAt);
    document.getElementById('admin-ann-expires-at').value = toLocalDatetimeInputValue(ann.expiresAt);
    document.getElementById('admin-ann-enabled').checked = Boolean(ann.enabled);
    document.getElementById('admin-ann-pinned').checked = Boolean(ann.pinned);
    document.getElementById('admin-ann-dismissible').checked = ann.dismissible !== false;
    renderAdminAnnLivePreview();
    document.getElementById('admin-ann-form-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  /**
   * 渲染管理后台「系统公告」卡片列表。
   * @returns {void}
   */
  const renderAdminAnnouncements = () => {
    document.getElementById('admin-tab-announcements-badge').textContent = String(state.admin.announcementsActiveCount ?? 0);
    const listEl = document.getElementById('admin-announcements-list');
    const items = state.admin.announcements || [];
    if (!items.length) {
      listEl.innerHTML = '<div class="folio-box empty-stage" style="margin:0;"><p class="empty-symbol" aria-hidden="true">䷫</p><h3 class="empty-title">暂无系统公告</h3><p class="empty-desc">可在上方发布新公告，向全站或指定受众推送顶部横幅提示。</p></div>';
      return;
    }

    listEl.innerHTML = items.map((ann) => {
      const eff = resolveAnnouncementStatus(ann);
      const stMeta = ANN_STATUS_META[eff] || ANN_STATUS_META.active;
      const lvMeta = ANN_LEVEL_META[ann.level] || ANN_LEVEL_META.info;
      const audLabel = ANN_AUDIENCE_META[ann.audience] || ann.audience || '全站访问者';
      const startStr = ann.startsAt ? String(ann.startsAt).slice(0, 16).replace('T', ' ') : '立即生效';
      const expStr = ann.expiresAt ? String(ann.expiresAt).slice(0, 16).replace('T', ' ') : '长期有效';
      const updatedStr = ann.updatedAt ? String(ann.updatedAt).slice(0, 16).replace('T', ' ') : '';

      return `<article class="admin-ann-card${eff !== 'active' ? ' is-inactive-invite' : ''}${ann.pinned ? ' is-pinned-ann' : ''}" data-admin-ann-id="${escapeHtml(ann.id)}">`
        + `<div class="admin-ann-card-head">`
        + `<div class="admin-ai-card-title-row">`
        + (ann.pinned ? '<span class="verify-status-pill is-partial">置顶</span>' : '')
        + `<span class="rule-tag ${lvMeta.cls}">${escapeHtml(lvMeta.label)}</span>`
        + `<span class="admin-status-badge ${stMeta.cls}">${stMeta.label}</span>`
        + `<span class="cat-pill">${escapeHtml(audLabel)}</span>`
        + (ann.dismissible === false ? '<span class="rule-tag tone-warn">不可关闭</span>' : '')
        + `</div>`
        + `<span class="box-hint">${escapeHtml(updatedStr)}</span>`
        + `</div>`
        + (ann.title ? `<h4 class="admin-ann-title">${escapeHtml(ann.title)}</h4>` : '')
        + `<p class="admin-ann-content">${escapeHtml(ann.content || '')}</p>`
        + `<div class="admin-invite-meta-row">`
        + `<span>窗口：${escapeHtml(startStr)} → ${escapeHtml(expStr)}</span>`
        + `<span>发布人：<strong>${escapeHtml(ann.createdByName || ann.createdBy || '管理员')}</strong></span>`
        + `</div>`
        + `<div class="admin-user-actions">`
        + `<button type="button" class="btn-outline btn-xs btn-admin-ann-edit">编辑</button>`
        + `<button type="button" class="btn-outline btn-xs btn-admin-ann-pin">${ann.pinned ? '取消置顶' : '置顶'}</button>`
        + `<button type="button" class="btn-outline btn-xs btn-admin-ann-toggle">${ann.enabled ? '停用' : '启用'}</button>`
        + `<button type="button" class="btn-ghost btn-xs btn-admin-ann-delete">删除</button>`
        + `</div>`
        + `</article>`;
    }).join('');
  };

  /**
   * 拉取管理后台系统公告列表（对接 `GET /api/admin/announcements`）。
   * @returns {Promise<void>}
   */
  const loadAdminAnnouncements = async () => {
    if (!isCurrentUserAdmin()) return;
    const { status, search } = state.admin.announcementFilter;
    const params = new URLSearchParams();
    if (status && status !== 'all') params.set('status', status);
    if (search.trim()) params.set('search', search.trim());
    try {
      const res = await apiJson(`/api/admin/announcements?${params.toString()}`);
      state.admin.announcements = Array.isArray(res.items) ? res.items : [];
      state.admin.announcementsTotal = Number(res.total ?? state.admin.announcements.length);
      state.admin.announcementsActiveCount = Number(res.activeCount ?? state.admin.announcements.filter((a) => resolveAnnouncementStatus(a) === 'active').length);
      renderAdminAnnouncements();
    } catch (err) {
      showToast(`读取系统公告失败：${err.message}`);
    }
  };

  /**
   * 提交发布或修改系统公告（对接 `POST /api/admin/announcements` 与 `PUT /api/admin/announcements/:id`）。
   * @param {Event} evt - 表单提交事件。
   * @returns {Promise<void>}
   */
  const handleAdminAnnSubmit = async (evt) => {
    evt.preventDefault();
    const idVal = document.getElementById('admin-ann-id').value.trim();
    const content = document.getElementById('admin-ann-content').value.trim();
    if (!content) {
      showToast('请填写公告正文内容');
      return;
    }
    const startsRaw = document.getElementById('admin-ann-starts-at').value;
    const expiresRaw = document.getElementById('admin-ann-expires-at').value;
    const payload = {
      title: document.getElementById('admin-ann-title').value.trim(),
      content,
      level: document.getElementById('admin-ann-level').value || 'info',
      audience: document.getElementById('admin-ann-audience').value || 'all',
      startsAt: startsRaw ? new Date(startsRaw).toISOString() : null,
      expiresAt: expiresRaw ? new Date(expiresRaw).toISOString() : null,
      enabled: document.getElementById('admin-ann-enabled').checked,
      pinned: document.getElementById('admin-ann-pinned').checked,
      dismissible: document.getElementById('admin-ann-dismissible').checked
    };

    const btn = document.getElementById('btn-admin-ann-save');
    btn.disabled = true;
    btn.textContent = idVal ? '保存中…' : '发布中…';
    try {
      const res = idVal
        ? await apiJson(`/api/admin/announcements/${encodeURIComponent(idVal)}`, payload, 'PUT')
        : await apiJson('/api/admin/announcements', payload);
      if (Array.isArray(res.items)) state.admin.announcements = res.items;
      if (res.activeCount != null) state.admin.announcementsActiveCount = Number(res.activeCount);
      resetAdminAnnForm();
      renderAdminAnnouncements();
      showToast(idVal ? '系统公告已更新（客户端自动重显）' : '系统公告已发布生效');
      await Promise.all([loadAdminOverviewOnly(), loadAdminAnnouncements(), loadAdminAuditLogs(), loadSiteAnnouncements().catch(() => {})]);
    } catch (err) {
      showToast(`保存公告失败：${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = document.getElementById('admin-ann-id').value ? '保存公告修改' : '发布系统公告';
    }
  };

  /**
   * 切换管理后台八大功能子页签。
   * @param {'users'|'reviews'|'invites'|'ai'|'announcements'|'data'|'decision'|'audit'} tabId - 目标子页签标识。
   * @param {boolean} [autoLoad=true] - 切换后是否自动刷新该子页签数据。
   * @returns {void}
   */
  const switchAdminTab = (tabId, autoLoad = true) => {
    const nextTab = ['users', 'reviews', 'invites', 'access-codes', 'ai', 'announcements', 'data', 'decision', 'audit'].includes(tabId) ? tabId : 'users';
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
      setAdminDecisionMode(state.admin.decisionMode || 'sample');
    } else if (nextTab === 'ai') {
      syncAdminAiFormControls();
      if (state.admin.aiFormScope === 'selected_users') renderAdminAiTargetPicker();
    } else if (nextTab === 'announcements') {
      renderAdminAnnLivePreview();
    }
    if (!autoLoad || !isCurrentUserAdmin()) return;
    if (nextTab === 'users') loadAdminUsers();
    else if (nextTab === 'reviews') Promise.all([loadAdminSettings(), loadAdminReviews()]);
    else if (nextTab === 'invites') loadAdminInvites();
    else if (nextTab === 'access-codes') Promise.all([loadAdminSettings(), loadAdminAccessCodes()]);
    else if (nextTab === 'ai') loadAdminAiConfigs();
    else if (nextTab === 'announcements') loadAdminAnnouncements();
    else if (nextTab === 'data') loadAdminReadings();
    else if (nextTab === 'decision') loadAdminOptimizations();
    else if (nextTab === 'audit') loadAdminAuditLogs();
  };

  /**
   * 并发拉取管理后台全部核心数据。
   * @returns {Promise<void>}
   */
  const loadAdminDashboard = async () => {
    if (!isCurrentUserAdmin()) return;
    try {
      await Promise.all([
        loadAdminOverviewOnly(),
        loadAdminUsers(),
        loadAdminSettings(),
        loadAdminReviews(),
        loadAdminInvites(),
        loadAdminAccessCodes(),
        loadAdminAiConfigs(),
        loadAdminAnnouncements(),
        loadAdminReadings(),
        loadAdminOptimizations(),
        loadAdminAuditLogs()
      ]);
      renderAdminCohortSummary();
      renderAdminAnnLivePreview();
      if (state.admin.decisionMode === 'manual') syncAdminManualEditor(false);
    } catch (err) {
      showToast(`加载管理后台失败：${err.message}`);
    }
  };

  /**
   * 重置管理员定向提案搜索与筛选条件并重新拉取列表。
   * @returns {Promise<void>}
   */
  const resetAdminOptFilters = async () => {
    state.admin.optFilter = { search: '', status: '', targetScope: '', analyzerMode: '', onlyRollbackable: false };
    document.getElementById('admin-opt-search').value = '';
    document.getElementById('admin-opt-status-filter').value = '';
    document.getElementById('admin-opt-scope-filter').value = '';
    document.getElementById('admin-opt-source-filter').value = '';
    await loadAdminOptimizations();
  };

  /**
   * 绑定管理后台全部交互事件。
   * @returns {void}
   */
  const bindAdminEvents = () => {
    document.getElementById('btn-admin-refresh').addEventListener('click', () => loadAdminDashboard());
    document.getElementById('btn-admin-backup-export').addEventListener('click', handleAdminExportBackup);
    document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchAdminTab(btn.dataset.adminTab));
    });
    document.getElementById('admin-kpi-grid').addEventListener('click', (evt) => {
      const jumpCard = evt.target.closest('[data-admin-kpi-jump]');
      if (jumpCard) switchAdminTab(jumpCard.dataset.adminKpiJump);
    });
    document.getElementById('admin-quick-ops-bar')?.addEventListener('click', (evt) => {
      const opBtn = evt.target.closest('[data-admin-quick-op]');
      if (!opBtn) return;
      const op = opBtn.dataset.adminQuickOp;
      if (op === 'new-ai') {
        resetAdminAiForm();
        switchAdminTab('ai');
        document.getElementById('admin-ai-cfg-name')?.focus();
      } else if (op === 'new-ann') {
        resetAdminAnnForm();
        switchAdminTab('announcements');
        document.getElementById('admin-ann-content')?.focus();
      } else if (op === 'new-invite') {
        switchAdminTab('invites');
        document.getElementById('admin-inv-note')?.focus();
      } else if (op === 'new-access-code') {
        switchAdminTab('access-codes');
        document.getElementById('admin-ac-note')?.focus();
      } else if (op === 'go-reviews') {
        switchAdminTab('reviews');
      }
    });

    // 子页签 1：用户管理筛选、排序、分页、批量治理与新建
    let userSearchTimer = null;
    document.getElementById('admin-user-search').addEventListener('input', (evt) => {
      state.admin.userFilter.search = evt.target.value;
      state.admin.userPage = 1;
      window.clearTimeout(userSearchTimer);
      userSearchTimer = window.setTimeout(() => loadAdminUsers(), 200);
    });
    document.getElementById('admin-user-role-filter').addEventListener('change', (evt) => {
      state.admin.userFilter.role = evt.target.value;
      state.admin.userPage = 1;
      loadAdminUsers();
    });
    document.getElementById('admin-user-status-filter').addEventListener('change', (evt) => {
      state.admin.userFilter.status = evt.target.value;
      state.admin.userPage = 1;
      loadAdminUsers();
    });
    document.getElementById('admin-user-sort-filter')?.addEventListener('change', (evt) => {
      state.admin.userFilter.sortBy = evt.target.value || 'role_created';
      state.admin.userPage = 1;
      loadAdminUsers();
    });
    document.getElementById('admin-users-pagination')?.addEventListener('click', (evt) => {
      const btn = evt.target.closest('[data-user-page]');
      if (!btn || btn.disabled) return;
      state.admin.userPage = Math.max(1, Number(btn.dataset.userPage) || 1);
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
    document.getElementById('btn-admin-batch-revoke-sessions')?.addEventListener('click', async () => {
      if (!state.admin.selectedUserIds.length) {
        showToast('请先勾选至少一位目标用户');
        return;
      }
      const ok = await openConfirmDialog({
        title: '批量强踢所选用户会话',
        message: `确定立即吊销已选 ${state.admin.selectedUserIds.length} 位用户的全部活跃设备会话吗？`,
        detail: '当前登录管理员将受安全护栏保护自动跳过；其余被选用户将在所有设备立即退出。',
        confirmText: '确认批量强踢',
        danger: true
      });
      if (ok) runAdminBatchUserAction([...state.admin.selectedUserIds], 'revoke_sessions');
    });
    document.getElementById('btn-admin-assign-ai-users')?.addEventListener('click', () => {
      const picked = [...state.admin.selectedUserIds];
      if (!picked.length) {
        showToast('请先勾选至少一位目标用户');
        return;
      }
      state.admin.aiFormTargetUserIds = picked;
      switchAdminTab('ai');
      setAdminAiScope('selected_users');
      document.getElementById('admin-ai-form-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      showToast(`已带入 ${picked.length} 位定向下发目标用户，请配置并保存托管 AI 通道`);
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

    document.getElementById('admin-users-list').addEventListener('submit', async (evt) => {
      const form = evt.target.closest('.admin-user-edit-form');
      if (!form) return;
      evt.preventDefault();
      const userId = form.dataset.editUserId;
      const fd = new FormData(form);
      const displayName = String(fd.get('displayName') || '').trim();
      const email = String(fd.get('email') || '').trim();
      const bio = String(fd.get('bio') || '').trim();
      const reviewNote = String(fd.get('reviewNote') || '').trim();
      if (!displayName) {
        showToast('显示昵称不能为空');
        return;
      }
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}`, { displayName, email, bio, reviewNote }, 'PUT');
        showToast('已更新用户资料');
        await Promise.all([loadAdminUsers(), loadAdminUserDetail(userId), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`保存用户资料失败：${err.message}`);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    document.getElementById('admin-users-list').addEventListener('click', async (evt) => {
      if (evt.target.closest('.btn-admin-reset-user-filters')) {
        state.admin.userFilter = { search: '', role: '', status: '', sortBy: 'role_created' };
        state.admin.userPage = 1;
        document.getElementById('admin-user-search').value = '';
        document.getElementById('admin-user-role-filter').value = '';
        document.getElementById('admin-user-status-filter').value = '';
        const sortEl = document.getElementById('admin-user-sort-filter');
        if (sortEl) sortEl.value = 'role_created';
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
        if (state.admin.expandedDetailUserId === userId) loadAdminUserDetail(userId);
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
          input: { label: '新密码（至少 8 位，含字母和数字）', placeholder: '请输入至少 8 位，含字母和数字', type: 'password', required: true, minLength: 8 }
        });
        if (!pr.confirmed) return;
        if (pr.value.length < 8 || !/[A-Za-z]/.test(pr.value) || !/\d/.test(pr.value)) {
          showToast('新密码至少 8 位，且需同时包含字母和数字');
          return;
        }
        try {
          await apiJson(`/api/admin/users/${encodeURIComponent(userId)}`, { resetPassword: pr.value }, 'PUT');
          showToast(`已重置「${user.displayName || user.username}」的登录密码`);
          loadAdminAuditLogs();
        } catch (err) {
          showToast(`重置密码失败：${err.message}`);
        }
        return;
      }
      const kickOneBtn = evt.target.closest('.btn-admin-user-kick-one-session');
      if (kickOneBtn) {
        const sessionId = kickOneBtn.dataset.sessionId;
        const ok = await openConfirmDialog({
          title: '下线单台设备会话',
          message: `确定立即吊销「${user.displayName || user.username}」的该台设备会话吗？`,
          detail: '仅该设备会被强制下线，其他已登录设备不受影响。',
          confirmText: '确认下线',
          danger: true
        });
        if (!ok) return;
        try {
          await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}`, undefined, 'DELETE');
          showToast('已下线该台设备会话');
          await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminUserDetail(userId), loadAdminAuditLogs()]);
        } catch (err) {
          showToast(`下线设备失败：${err.message}`);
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
    document.getElementById('btn-admin-goto-access-codes')?.addEventListener('click', () => switchAdminTab('access-codes'));
    document.getElementById('btn-admin-ac-goto-policy')?.addEventListener('click', () => {
      switchAdminTab('reviews');
      document.getElementById('admin-set-allow-access-code')?.focus();
    });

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

    document.getElementById('admin-invites-list').addEventListener('submit', async (evt) => {
      const form = evt.target.closest('.admin-invite-edit-form');
      if (!form) return;
      evt.preventDefault();
      const invId = form.dataset.editInviteId;
      const fd = new FormData(form);
      const payload = {
        maxUses: Number.parseInt(String(fd.get('maxUses') ?? '1'), 10),
        boundEmail: String(fd.get('boundEmail') || '').trim(),
        note: String(fd.get('note') || '').trim()
      };
      const rawDays = String(fd.get('expiresInDays') || '').trim();
      if (rawDays !== '') {
        payload.expiresInDays = Number(rawDays);
      }
      try {
        await apiJson(`/api/admin/invites/${encodeURIComponent(invId)}`, payload, 'PUT');
        state.admin.editingInviteId = null;
        showToast('已更新邀请码配置');
        await Promise.all([loadAdminOverviewOnly(), loadAdminInvites(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`更新邀请码失败：${err.message}`);
      }
    });

    document.getElementById('admin-invites-list').addEventListener('click', async (evt) => {
      const card = evt.target.closest('[data-admin-invite-id]');
      if (!card) return;
      const invId = card.dataset.adminInviteId;
      const code = card.dataset.adminInviteCode;

      if (evt.target.closest('.btn-admin-inv-edit')) {
        state.admin.editingInviteId = state.admin.editingInviteId === invId ? null : invId;
        renderAdminInvites();
        return;
      }
      if (evt.target.closest('.btn-admin-inv-edit-cancel')) {
        state.admin.editingInviteId = null;
        renderAdminInvites();
        return;
      }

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

    // 子页签：网站访问码管理
    document.getElementById('admin-access-code-create-form')?.addEventListener('submit', handleAdminCreateAccessCodes);
    document.getElementById('admin-access-code-create-form')?.addEventListener('click', (evt) => {
      const presetBtn = evt.target.closest('.admin-ac-preset-btn');
      if (!presetBtn) return;
      const input = document.getElementById('admin-ac-max-uses');
      if (input) input.value = presetBtn.dataset.acUses ?? '1';
    });
    document.getElementById('btn-admin-copy-new-ac')?.addEventListener('click', () => {
      const links = (state.admin.recentlyCreatedAccessCodes || []).map((ac) => `${ac.code}  ${buildAccessCodeShareUrl(ac.code)}`);
      if (links.length) copyTextToClipboard(links.join('\n'), `已复制全部 ${links.length} 条访问码直达链接`);
    });
    document.getElementById('btn-admin-close-new-ac')?.addEventListener('click', () => {
      document.getElementById('admin-ac-created-box')?.classList.add('is-hidden');
    });
    document.getElementById('admin-ac-created-list')?.addEventListener('click', (evt) => {
      const btn = evt.target.closest('.btn-copy-created-ac-link');
      if (btn) copyTextToClipboard(buildAccessCodeShareUrl(btn.dataset.code), `已复制访问码直达链接（${btn.dataset.code}）`);
    });
    document.getElementById('admin-ac-status-filter')?.addEventListener('change', (evt) => {
      state.admin.accessCodesFilter.status = evt.target.value;
      loadAdminAccessCodes();
    });
    let acSearchTimer = null;
    document.getElementById('admin-ac-search')?.addEventListener('input', (evt) => {
      state.admin.accessCodesFilter.search = evt.target.value;
      window.clearTimeout(acSearchTimer);
      acSearchTimer = window.setTimeout(() => loadAdminAccessCodes(), 200);
    });
    document.getElementById('btn-admin-ac-refresh')?.addEventListener('click', () => loadAdminAccessCodes());

    document.getElementById('admin-access-codes-list')?.addEventListener('submit', async (evt) => {
      const form = evt.target.closest('.admin-access-code-edit-form');
      if (!form) return;
      evt.preventDefault();
      const acId = form.dataset.editAcId;
      const fd = new FormData(form);
      const payload = {
        maxUses: Number.parseInt(String(fd.get('maxUses') ?? '1'), 10),
        sessionHours: Number.parseInt(String(fd.get('sessionHours') ?? '24'), 10),
        note: String(fd.get('note') || '').trim()
      };
      const rawDays = String(fd.get('expiresInDays') || '').trim();
      if (rawDays !== '') payload.expiresInDays = Number(rawDays);
      try {
        await apiJson(`/api/admin/access-codes/${encodeURIComponent(acId)}`, payload, 'PATCH');
        state.admin.editingAccessCodeId = null;
        showToast('已更新访问码设置');
        await Promise.all([loadAdminOverviewOnly(), loadAdminAccessCodes(), loadAdminAuditLogs()]);
      } catch (err) {
        showToast(`更新访问码失败：${err.message}`);
      }
    });

    document.getElementById('admin-access-codes-list')?.addEventListener('click', async (evt) => {
      const card = evt.target.closest('[data-admin-ac-id]');
      if (!card) return;
      const acId = card.dataset.adminAcId;
      const code = card.dataset.adminAcCode;

      if (evt.target.closest('.btn-admin-ac-edit')) {
        state.admin.editingAccessCodeId = state.admin.editingAccessCodeId === acId ? null : acId;
        renderAdminAccessCodes();
        return;
      }
      if (evt.target.closest('.btn-admin-ac-edit-cancel')) {
        state.admin.editingAccessCodeId = null;
        renderAdminAccessCodes();
        return;
      }
      if (evt.target.closest('.btn-admin-ac-usages')) {
        state.admin.expandedAccessCodeUsagesId = state.admin.expandedAccessCodeUsagesId === acId ? null : acId;
        renderAdminAccessCodes();
        return;
      }
      if (evt.target.closest('.btn-admin-ac-copy-code')) {
        copyTextToClipboard(code, `已复制访问码：${code}`);
        return;
      }
      if (evt.target.closest('.btn-admin-ac-copy-link')) {
        copyTextToClipboard(buildAccessCodeShareUrl(code), `已复制访问码直达链接（${code}）`);
        return;
      }
      if (evt.target.closest('.btn-admin-ac-revoke')) {
        try {
          await apiJson(`/api/admin/access-codes/${encodeURIComponent(acId)}`, { status: 'revoked' }, 'PATCH');
          showToast(`已吊销访问码 ${code} 并清除活跃通行`);
          await Promise.all([loadAdminOverviewOnly(), loadAdminAccessCodes(), loadAdminAuditLogs()]);
        } catch (err) {
          showToast(`吊销访问码失败：${err.message}`);
        }
        return;
      }
      if (evt.target.closest('.btn-admin-ac-enable')) {
        try {
          await apiJson(`/api/admin/access-codes/${encodeURIComponent(acId)}`, { status: 'active' }, 'PATCH');
          showToast(`已重新启用访问码 ${code}`);
          await Promise.all([loadAdminOverviewOnly(), loadAdminAccessCodes(), loadAdminAuditLogs()]);
        } catch (err) {
          showToast(`启用访问码失败：${err.message}`);
        }
        return;
      }
      if (evt.target.closest('.btn-admin-ac-delete')) {
        const ok = await openConfirmDialog({
          title: '删除网站访问码',
          message: `确定永久删除访问码「${code}」吗？`,
          detail: '删除后该访问码及其全部访客通行会话将立即失效。',
          confirmText: '确认删除',
          danger: true
        });
        if (!ok) return;
        try {
          await apiJson(`/api/admin/access-codes/${encodeURIComponent(acId)}`, undefined, 'DELETE');
          showToast(`已删除访问码 ${code}`);
          await Promise.all([loadAdminOverviewOnly(), loadAdminAccessCodes(), loadAdminAuditLogs()]);
        } catch (err) {
          showToast(`删除访问码失败：${err.message}`);
        }
      }
    });

    // 子页签 4：用户数据稽核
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
    document.getElementById('btn-admin-goto-decision-from-data').addEventListener('click', () => switchAdminTab('decision'));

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

    // 子页签 5：选定样本决策更新 + 手动策略微调 + 提案搜索与原子回退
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
      showToast('已清空样本限定');
    });

    document.querySelectorAll('[data-admin-decision-mode]').forEach((btn) => {
      btn.addEventListener('click', () => setAdminDecisionMode(btn.dataset.adminDecisionMode));
    });
    document.querySelectorAll('[data-admin-target-scope]').forEach((btn) => {
      btn.addEventListener('click', () => setAdminTargetScope(btn.dataset.adminTargetScope));
    });
    document.getElementById('btn-admin-opt-propose').addEventListener('click', () => runAdminDecisionOptimize(false));
    document.getElementById('btn-admin-opt-apply').addEventListener('click', () => runAdminDecisionOptimize(true));

    // 管理员手动策略微调事件
    document.getElementById('btn-admin-manual-reset-global').addEventListener('click', () => {
      syncAdminManualEditor(true);
      showToast('已重置为当前全局默认策略模板');
    });
    document.getElementById('btn-admin-manual-reset-default').addEventListener('click', () => {
      const ed = ensureAdminManualEditor();
      if (!ed) return;
      ed.resetToDefault();
      showToast('已载入系统出厂古法默认参数');
    });
    document.getElementById('btn-admin-manual-propose').addEventListener('click', () => runAdminManualDecision(false));
    document.getElementById('btn-admin-manual-apply').addEventListener('click', () => runAdminManualDecision(true));

    // 管理员提案多维搜索与筛选条
    document.getElementById('admin-opt-search').addEventListener('input', (evt) => {
      state.admin.optFilter.search = evt.target.value;
      window.clearTimeout(adminOptSearchTimer);
      adminOptSearchTimer = window.setTimeout(() => loadAdminOptimizations(), 180);
    });
    document.getElementById('admin-opt-status-filter').addEventListener('change', (evt) => {
      state.admin.optFilter.status = evt.target.value;
      if (evt.target.value !== 'applied') state.admin.optFilter.onlyRollbackable = false;
      loadAdminOptimizations();
    });
    document.getElementById('admin-opt-scope-filter').addEventListener('change', (evt) => {
      state.admin.optFilter.targetScope = evt.target.value;
      loadAdminOptimizations();
    });
    document.getElementById('admin-opt-source-filter').addEventListener('change', (evt) => {
      state.admin.optFilter.analyzerMode = evt.target.value;
      loadAdminOptimizations();
    });
    document.getElementById('btn-admin-opt-only-rollbackable').addEventListener('click', () => {
      const next = !state.admin.optFilter.onlyRollbackable;
      state.admin.optFilter.onlyRollbackable = next;
      document.getElementById('admin-opt-status-filter').value = next ? 'applied' : state.admin.optFilter.status;
      loadAdminOptimizations();
    });
    document.getElementById('btn-admin-opt-filter-reset').addEventListener('click', () => resetAdminOptFilters());

    // 管理员提案列表操作（撤回 + 409 冲突明细诊断 / 采纳下发 / 驳回 / 重置筛选）
    document.getElementById('admin-optimizations-list').addEventListener('click', async (evt) => {
      if (evt.target.closest('.btn-admin-opt-reset-inline')) {
        await resetAdminOptFilters();
        return;
      }

      const card = evt.target.closest('[data-admin-run-id]');
      if (!card) return;
      const runId = Number(card.dataset.adminRunId);
      const run = state.admin.optimizations.find((r) => Number(r.id) === runId);

      const rollbackBtn = evt.target.closest('.btn-admin-rollback-proposal');
      if (rollbackBtn) {
        const scope = ADMIN_SCOPE_META[run?.targetScope]?.label || '原下发范围';
        if (!await openConfirmDialog({
          title: `撤回定向决策 #${runId}？`,
          message: `将「${scope}」恢复到本次下发前各自的策略版本。`,
          detail: '不会删除卦录或历史策略。系统严格执行原子校验：若任一目标已切换新版本，本次操作不会修改任何目标，并列出具体冲突清单。',
          confirmText: '确认撤回',
          danger: true
        })) return;
        rollbackBtn.disabled = true;
        try {
          await apiJson(`/api/admin/strategy/optimizations/${runId}/rollback`, {});
        } catch (err) {
          const conflicts = err.data?.conflicts;
          if (err.status === 409 && Array.isArray(conflicts) && conflicts.length) {
            await openConfirmDialog({
              title: `无法原子撤回提案 #${runId}（检测到 ${conflicts.length} 处版本漂移）`,
              message: '为保证原子一致性，本次操作未修改任何用户或模板。请先核查以下已变更目标：',
              detail: formatRollbackConflictLines(conflicts),
              confirmText: '我知道了',
              cancelText: '关闭',
              danger: false
            });
          } else {
            showToast(`撤回失败：${err.message}`);
          }
          rollbackBtn.disabled = false;
          return;
        }
        try {
          await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminOptimizations(), loadAdminAuditLogs()]);
          const current = await apiJson('/api/strategy/current');
          state.activeStrategy = current.strategy || current;
          refreshHeaderStatus();
          syncCastDefaultsFromStrategy({ applyMode: false });
          showToast(`定向决策 #${runId} 已原子撤回`);
        } catch {
          showToast('撤回已完成，刷新页面即可查看最新状态');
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
          await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminOptimizations(), loadAdminAuditLogs()]);
          const currentRes = await apiJson('/api/strategy/current');
          state.activeStrategy = currentRes.strategy || currentRes;
          refreshHeaderStatus();
          syncCastDefaultsFromStrategy({ applyMode: false });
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

    // 子页签 4：AI 服务统一下发与托管池
    document.getElementById('btn-admin-save-ai-policy').addEventListener('click', handleAdminSaveAiPolicy);
    document.getElementById('btn-admin-ai-form-reset').addEventListener('click', resetAdminAiForm);
    document.getElementById('btn-admin-ai-cancel-edit').addEventListener('click', resetAdminAiForm);
    document.getElementById('btn-admin-ai-refresh').addEventListener('click', () => loadAdminAiConfigs());
    document.getElementById('admin-ai-config-form').addEventListener('submit', handleAdminAiSubmit);
    document.getElementById('btn-admin-ai-test-draft').addEventListener('click', handleAdminAiTestDraft);
    document.getElementById('btn-admin-ai-fetch-models').addEventListener('click', handleAdminAiFetchModels);
    document.getElementById('btn-admin-ai-toggle-key').addEventListener('click', () => {
      const input = document.getElementById('admin-ai-cfg-apikey');
      const isPwd = input.type === 'password';
      input.type = isPwd ? 'text' : 'password';
      document.getElementById('btn-admin-ai-toggle-key').textContent = isPwd ? '隐藏' : '显示';
    });
    document.getElementById('admin-ai-preset-bar').addEventListener('click', (evt) => {
      const btn = evt.target.closest('[data-admin-ai-preset]');
      if (btn) applyAdminAiPreset(btn.dataset.adminAiPreset);
    });
    document.getElementById('admin-ai-cfg-provider').addEventListener('change', syncAdminAiFormControls);
    document.getElementById('admin-ai-cfg-model').addEventListener('input', syncAdminAiFormControls);
    document.getElementById('admin-ai-cfg-context-window').addEventListener('input', syncAdminAiFormControls);
    document.getElementById('admin-ai-ctx-presets').addEventListener('click', (evt) => {
      const btn = evt.target.closest('[data-admin-ai-ctx]');
      if (!btn) return;
      document.getElementById('admin-ai-cfg-context-window').value = btn.dataset.adminAiCtx;
      syncAdminAiFormControls();
    });
    document.getElementById('admin-ai-reasoning-presets').addEventListener('click', (evt) => {
      const btn = evt.target.closest('[data-admin-ai-reasoning]');
      if (!btn) return;
      state.admin.aiFormReasoning = btn.dataset.adminAiReasoning;
      syncAdminAiFormControls();
    });
    document.getElementById('admin-ai-recommended-models').addEventListener('click', (evt) => {
      const btn = evt.target.closest('[data-admin-ai-pick-model]');
      if (!btn) return;
      document.getElementById('admin-ai-cfg-model').value = btn.dataset.adminAiPickModel;
      syncAdminAiFormControls();
    });
    document.getElementById('admin-ai-fetched-models-list').addEventListener('click', (evt) => {
      const btn = evt.target.closest('[data-admin-ai-pick-model]');
      if (!btn) return;
      document.getElementById('admin-ai-cfg-model').value = btn.dataset.adminAiPickModel;
      syncAdminAiFormControls();
    });
    document.getElementById('admin-ai-fetched-models-filter').addEventListener('input', (evt) => {
      state.admin.aiFetchedModelsFilter = evt.target.value;
      renderAdminAiFetchedModels();
    });
    document.querySelectorAll('[data-admin-ai-scope]').forEach((btn) => {
      btn.addEventListener('click', () => setAdminAiScope(btn.dataset.adminAiScope));
    });
    document.getElementById('admin-ai-user-picker-search').addEventListener('input', (evt) => {
      state.admin.aiUserPickerSearch = evt.target.value;
      renderAdminAiTargetPicker();
    });
    document.getElementById('btn-admin-ai-import-selected-users').addEventListener('click', () => {
      if (!state.admin.selectedUserIds.length) {
        showToast('用户管理页尚未勾选任何用户');
        return;
      }
      const merged = new Set([...state.admin.aiFormTargetUserIds, ...state.admin.selectedUserIds]);
      state.admin.aiFormTargetUserIds = [...merged];
      renderAdminAiTargetPicker();
      showToast(`已合并带入 ${state.admin.aiFormTargetUserIds.length} 位目标用户`);
    });
    document.getElementById('btn-admin-ai-clear-target-users').addEventListener('click', () => {
      state.admin.aiFormTargetUserIds = [];
      renderAdminAiTargetPicker();
    });
    document.getElementById('admin-ai-target-users-chips').addEventListener('click', (evt) => {
      const btn = evt.target.closest('[data-admin-ai-rm-user]');
      if (!btn) return;
      const uid = btn.dataset.adminAiRmUser;
      state.admin.aiFormTargetUserIds = state.admin.aiFormTargetUserIds.filter((id) => id !== uid);
      renderAdminAiTargetPicker();
    });
    document.getElementById('admin-ai-target-users-list').addEventListener('change', (evt) => {
      const cb = evt.target.closest('.admin-ai-target-checkbox');
      if (!cb) return;
      const set = new Set(state.admin.aiFormTargetUserIds);
      if (cb.checked) set.add(cb.value);
      else set.delete(cb.value);
      state.admin.aiFormTargetUserIds = [...set];
      renderAdminAiTargetPicker();
    });
    document.getElementById('admin-ai-configs-list').addEventListener('click', async (evt) => {
      const card = evt.target.closest('[data-admin-ai-id]');
      if (!card) return;
      const cfgId = Number(card.dataset.adminAiId);
      const cfg = state.admin.aiConfigs.find((c) => Number(c.id) === cfgId);
      if (!cfg) return;

      if (evt.target.closest('.btn-admin-ai-edit')) {
        populateAdminAiForm(cfg);
        return;
      }
      if (evt.target.closest('.btn-admin-ai-test-one')) {
        const btn = evt.target.closest('.btn-admin-ai-test-one');
        btn.disabled = true;
        btn.textContent = '探测中…';
        try {
          const res = await apiJson(`/api/admin/ai/configs/${cfgId}/test`, {});
          if (Array.isArray(res.items)) state.admin.aiConfigs = res.items;
          if (res.stats) state.admin.aiStats = res.stats;
          renderAdminAiStats();
          renderAdminAiConfigs();
          const r = res.result || res;
          showToast(r.ok
            ? `「${cfg.name}」探测成功（${r.latencyMs ?? 0} ms）`
            : `「${cfg.name}」探测失败：${r.error || '请检查地址或密钥'}`);
          loadAdminAuditLogs();
        } catch (err) {
          showToast(`探测失败：${err.message}`);
        } finally {
          btn.disabled = false;
          btn.textContent = '测试连通';
        }
        return;
      }
      if (evt.target.closest('.btn-admin-ai-activate')) {
        try {
          const res = await apiJson(`/api/admin/ai/configs/${cfgId}/activate`, {});
          if (Array.isArray(res.items)) state.admin.aiConfigs = res.items;
          if (res.policy) state.admin.aiPolicy = res.policy;
          if (res.stats) state.admin.aiStats = res.stats;
          renderAdminAiStats();
          renderAdminAiConfigs();
          showToast(`已将「${cfg.name}」设为默认托管通道`);
          await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminAuditLogs(), loadAiConfigs().catch(() => {})]);
        } catch (err) {
          showToast(`设默认失败：${err.message}`);
        }
        return;
      }
      if (evt.target.closest('.btn-admin-ai-toggle')) {
        const nextEnabled = cfg.enabled === false;
        try {
          const res = await apiJson(`/api/admin/ai/configs/${cfgId}`, { enabled: nextEnabled }, 'PUT');
          if (Array.isArray(res.items)) state.admin.aiConfigs = res.items;
          if (res.policy) state.admin.aiPolicy = res.policy;
          if (res.stats) state.admin.aiStats = res.stats;
          renderAdminAiStats();
          renderAdminAiConfigs();
          showToast(`已${nextEnabled ? '启用' : '停用'}托管通道「${cfg.name}」`);
          await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminAuditLogs(), loadAiConfigs().catch(() => {})]);
        } catch (err) {
          showToast(`切换启停失败：${err.message}`);
        }
        return;
      }
      if (evt.target.closest('.btn-admin-ai-delete')) {
        const ok = await openConfirmDialog({
          title: '删除托管 AI 通道',
          message: `确定永久移除托管通道「${cfg.name}」吗？`,
          detail: `模型：${cfg.model || '未设置'}。已选择该通道的用户将自动切换至其余可用托管通道，不影响历史解卦记录。`,
          confirmText: '确认删除通道',
          danger: true
        });
        if (!ok) return;
        try {
          const res = await apiJson(`/api/admin/ai/configs/${cfgId}`, undefined, 'DELETE');
          if (Array.isArray(res.items)) state.admin.aiConfigs = res.items;
          if (res.policy) state.admin.aiPolicy = res.policy;
          if (res.stats) state.admin.aiStats = res.stats;
          if (Number(document.getElementById('admin-ai-cfg-id').value) === cfgId) resetAdminAiForm();
          renderAdminAiStats();
          renderAdminAiConfigs();
          showToast(`已删除托管通道「${cfg.name}」`);
          await Promise.all([loadAdminOverviewOnly(), loadAdminUsers(), loadAdminAuditLogs(), loadAiConfigs().catch(() => {})]);
        } catch (err) {
          showToast(`删除托管通道失败：${err.message}`);
        }
      }
    });

    // 子页签 5：系统公告与用户横幅下发
    document.getElementById('admin-ann-form').addEventListener('submit', handleAdminAnnSubmit);
    document.getElementById('btn-admin-ann-new').addEventListener('click', () => {
      resetAdminAnnForm();
      document.getElementById('admin-ann-content')?.focus();
    });
    document.getElementById('btn-admin-ann-reset').addEventListener('click', resetAdminAnnForm);
    ['admin-ann-title', 'admin-ann-content', 'admin-ann-level', 'admin-ann-pinned', 'admin-ann-dismissible'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', renderAdminAnnLivePreview);
    });
    document.querySelectorAll('[data-ann-expire-hours]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hours = Number(btn.dataset.annExpireHours || 0);
        const input = document.getElementById('admin-ann-expires-at');
        input.value = hours > 0 ? toLocalDatetimeInputValue(new Date(Date.now() + hours * 3600000).toISOString()) : '';
      });
    });
    document.getElementById('admin-ann-status-filter').addEventListener('change', (evt) => {
      state.admin.announcementFilter.status = evt.target.value;
      loadAdminAnnouncements();
    });
    let annSearchTimer = null;
    document.getElementById('admin-ann-search').addEventListener('input', (evt) => {
      state.admin.announcementFilter.search = evt.target.value;
      window.clearTimeout(annSearchTimer);
      annSearchTimer = window.setTimeout(() => loadAdminAnnouncements(), 200);
    });
    document.getElementById('btn-admin-ann-refresh').addEventListener('click', () => loadAdminAnnouncements());
    document.getElementById('admin-announcements-list').addEventListener('click', async (evt) => {
      const card = evt.target.closest('[data-admin-ann-id]');
      if (!card) return;
      const annId = card.dataset.adminAnnId;
      const ann = state.admin.announcements.find((a) => String(a.id) === String(annId));
      if (!ann) return;

      if (evt.target.closest('.btn-admin-ann-edit')) {
        populateAdminAnnForm(ann);
        return;
      }
      if (evt.target.closest('.btn-admin-ann-pin')) {
        try {
          await apiJson(`/api/admin/announcements/${encodeURIComponent(annId)}`, { pinned: !ann.pinned }, 'PUT');
          showToast(ann.pinned ? '已取消公告置顶' : '已置顶该公告');
          await Promise.all([loadAdminAnnouncements(), loadAdminAuditLogs(), loadSiteAnnouncements().catch(() => {})]);
        } catch (err) {
          showToast(`更新置顶状态失败：${err.message}`);
        }
        return;
      }
      if (evt.target.closest('.btn-admin-ann-toggle')) {
        try {
          await apiJson(`/api/admin/announcements/${encodeURIComponent(annId)}`, { enabled: !ann.enabled }, 'PUT');
          showToast(ann.enabled ? '已停用该系统公告' : '已启用该系统公告');
          await Promise.all([loadAdminOverviewOnly(), loadAdminAnnouncements(), loadAdminAuditLogs(), loadSiteAnnouncements().catch(() => {})]);
        } catch (err) {
          showToast(`切换公告状态失败：${err.message}`);
        }
        return;
      }
      if (evt.target.closest('.btn-admin-ann-delete')) {
        const ok = await openConfirmDialog({
          title: '删除系统公告',
          message: `确定永久删除公告「${ann.title || String(ann.content || '').slice(0, 24)}」吗？`,
          detail: '删除后全站用户端将不再显示该公告。',
          confirmText: '确认删除',
          danger: true
        });
        if (!ok) return;
        try {
          await apiJson(`/api/admin/announcements/${encodeURIComponent(annId)}`, undefined, 'DELETE');
          if (document.getElementById('admin-ann-id').value === String(annId)) resetAdminAnnForm();
          showToast('已删除系统公告');
          await Promise.all([loadAdminOverviewOnly(), loadAdminAnnouncements(), loadAdminAuditLogs(), loadSiteAnnouncements().catch(() => {})]);
        } catch (err) {
          showToast(`删除公告失败：${err.message}`);
        }
      }
    });

    // 子页签 8：安全审计日志筛选、分页、导出与刷新
    document.getElementById('admin-audit-action-filter').addEventListener('change', (evt) => {
      state.admin.auditFilter.action = evt.target.value;
      state.admin.auditPage = 1;
      loadAdminAuditLogs();
    });
    document.getElementById('admin-audit-status-filter').addEventListener('change', (evt) => {
      state.admin.auditFilter.status = evt.target.value;
      state.admin.auditPage = 1;
      loadAdminAuditLogs();
    });
    let auditSearchTimer = null;
    document.getElementById('admin-audit-search').addEventListener('input', (evt) => {
      state.admin.auditFilter.search = evt.target.value;
      state.admin.auditPage = 1;
      window.clearTimeout(auditSearchTimer);
      auditSearchTimer = window.setTimeout(() => loadAdminAuditLogs(), 200);
    });
    document.getElementById('admin-audit-pagination')?.addEventListener('click', (evt) => {
      const btn = evt.target.closest('[data-audit-page]');
      if (!btn || btn.disabled) return;
      state.admin.auditPage = Math.max(1, Number(btn.dataset.auditPage) || 1);
      loadAdminAuditLogs();
    });
    document.getElementById('btn-admin-audit-export')?.addEventListener('click', handleAdminExportAuditLogs);
    document.getElementById('btn-admin-audit-refresh').addEventListener('click', () => loadAdminAuditLogs());
    document.getElementById('btn-admin-audit-reset').addEventListener('click', () => {
      state.admin.auditFilter = { action: '', status: '', search: '' };
      state.admin.auditPage = 1;
      document.getElementById('admin-audit-action-filter').value = '';
      document.getElementById('admin-audit-status-filter').value = '';
      document.getElementById('admin-audit-search').value = '';
      loadAdminAuditLogs();
    });
  };

  return {
    resetAdminRuntimeState,
    switchAdminTab,
    setAdminTargetScope,
    setAdminDecisionMode,
    loadAdminOverviewOnly,
    loadAdminDashboard,
    loadAdminUsers,
    loadAdminAiConfigs,
    loadAdminAnnouncements,
    loadAdminReadings,
    loadAdminOptimizations,
    loadAdminAuditLogs,
    renderAdminReadings,
    renderAdminCohortSummary,
    renderAdminOptimizations,
    bindAdminEvents
  };
}
