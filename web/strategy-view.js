/**
 * @fileoverview 视图五「策略演进中心」前端业务控制器（纯原生 ESM）。
 * 负责验卦洞察、个人优化提案多维搜索与一键撤回、可视化手动策略微调（免验卦样本）以及策略版本时间线管理。
 */

import { DEFAULT_STRATEGY_CONFIG } from './offline-engine.js';
import { createStrategyEditor } from './strategy-editor.js';

const CREATOR_LABELS = {
  system: '系统基线',
  user: '个人手动微调',
  'user-manual': '个人手动微调',
  'admin-manual': '管理员手动下发',
  'ai-optimizer': 'AI 诊断优化',
  'statistical-optimizer': '统计优化器',
  'statistical-offline': '离线统计优化器',
  'admin-optimizer': '管理员定向优化',
  'user-rollback': '版本回滚',
  'admin-rollback': '管理员回退',
  'sync-pull': '云端同步'
};

const PROPOSAL_SOURCE_LABELS = {
  manual: '手动微调',
  ai: 'AI 智能诊断',
  statistical: '本地统计优化器'
};

/**
 * 构建策略版本参数摘要 HTML（用于时间线内联展开查看历史版本配置细节）。
 * @param {object} cfg - 策略配置对象。
 * @param {Function} escapeHtml - HTML 转义函数。
 * @param {Function} formatVal - 策略值格式化函数。
 * @returns {string} 参数快照摘要 HTML。
 */
function buildVersionSnapshotHtml(cfg, escapeHtml, formatVal) {
  const cast = cfg?.castingStrategy || {};
  const ly = cfg?.liuyaoWeights || {};
  const mh = cfg?.meihuaWeights || {};
  const zy = cfg?.zhouyiStrategy || {};
  const ai = cfg?.aiReadingStyle || {};
  const guidelines = Array.isArray(ai.customGuidelines) ? ai.customGuidelines : [];

  return `<div class="version-snapshot-grid">`
    + `<div><strong>起卦：</strong>默认 ${escapeHtml(formatVal(cast.defaultMode || 'liuyao'))} · ${escapeHtml(formatVal(cast.defaultDayBoundary || 'zi_23'))} · 真太阳时 ${escapeHtml(formatVal(Boolean(cast.defaultUseTrueSolarTime)))}</div>`
    + `<div><strong>六爻权重：</strong>月 ${escapeHtml(ly.monthWeight ?? 1)} / 日 ${escapeHtml(ly.dayWeight ?? 1)} / 动 ${escapeHtml(ly.movingLineWeight ?? 1.2)} / 空 ${escapeHtml(ly.xunkongPenalty ?? 1)} / 破 ${escapeHtml(ly.yuepoPenalty ?? 1)} / 暗动 ${escapeHtml(ly.andongBonus ?? 1)} / 世应 ${escapeHtml(ly.shiYingWeight ?? 1)}</div>`
    + `<div><strong>六爻口径：</strong>${escapeHtml(formatVal(ly.strictClassicPriority || 'zengshan'))} · 应期 ${escapeHtml(formatVal(ly.yingqiBias || 'balanced'))} · 神煞 ${escapeHtml(formatVal(Boolean(ly.includeShenshaInPrompt)))}</div>`
    + `<div><strong>梅花 / 周易：</strong>结局 ${escapeHtml(mh.outcomeWeight ?? 1.6)} / 互卦 ${escapeHtml(mh.processWeight ?? 1)} / 卦气 ${escapeHtml(mh.seasonalQiWeight ?? 1.2)} · 象传 ${escapeHtml(formatVal(zy.emphasizeXiangzhuan !== false))}</div>`
    + `<div><strong>AI 风格：</strong>${escapeHtml(formatVal(ai.directness || 'balanced'))} · ${escapeHtml(formatVal(ai.classicalCitationDepth || 'standard'))} · 经验准则 ${guidelines.length} 条</div>`
    + `</div>`;
}

/**
 * 创建个人「策略演进中心」业务控制器并绑定主应用的共享状态与服务方法。
 * @param {object} ctx - 主应用注入的上下文依赖对象。
 * @returns {object} 策略中心控制器方法集合。
 */
export function createStrategyController(ctx) {
  const {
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
  } = ctx;

  let manualEditor = null;
  let manualEditorDirty = false;
  let proposalSearchTimer = null;

  /**
   * 确保个人手动微调编辑器已挂载到 DOM。
   * @returns {object|null} 编辑器实例。
   */
  const ensureManualEditor = () => {
    const mountEl = document.getElementById('strategy-manual-editor-mount');
    if (!mountEl) return null;
    if (!manualEditor) {
      manualEditor = createStrategyEditor(mountEl, {
        idPrefix: 'user-se',
        formatVal: formatStrategyParamVal,
        getCategories: () => state.meta.categories || [],
        onChange: (snap) => {
          manualEditorDirty = snap.hasChanges;
          const btnApply = document.getElementById('btn-strategy-manual-apply');
          const btnPropose = document.getElementById('btn-strategy-manual-propose');
          const countEl = document.getElementById('strategy-manual-diff-badge');
          if (countEl) {
            countEl.textContent = snap.hasChanges ? `待保存 ${snap.diff.length} 项改动` : '与当前生效策略一致';
            countEl.className = `verify-status-pill ${snap.hasChanges ? 'is-partial' : ''}`;
          }
          if (btnApply) btnApply.disabled = !snap.hasChanges;
          if (btnPropose) btnPropose.disabled = !snap.hasChanges;
        }
      });
    }
    return manualEditor;
  };

  /**
   * 同步个人手动微调页的基线模板下拉框与编辑器当前基线。
   * @param {boolean} [forceReset=false] - 是否强制用当前生效策略重置草稿。
   * @returns {void}
   */
  const syncManualEditorFromActive = (forceReset = false) => {
    const selectEl = document.getElementById('strategy-tune-base-select');
    if (selectEl) {
      const activeId = state.activeStrategy?.id;
      const options = [
        `<option value="active">当前生效策略（v${escapeHtml(state.activeStrategy?.version || 1)} · ${escapeHtml(state.activeStrategy?.name || '正统基线')}）</option>`,
        `<option value="default">系统出厂默认参数（古法原生基线）</option>`
      ];
      state.strategyVersions.forEach((v) => {
        if (v.id === activeId) return;
        options.push(`<option value="ver:${escapeHtml(v.id)}">历史版本 v${escapeHtml(v.version)} · ${escapeHtml(v.name)}</option>`);
      });
      selectEl.innerHTML = options.join('');
    }
    const ed = ensureManualEditor();
    if (!ed) return;
    const baseCfg = state.activeStrategy?.config || DEFAULT_STRATEGY_CONFIG;
    ed.setBaseline(baseCfg, { keepDraft: !forceReset && manualEditorDirty });
    if (forceReset) manualEditorDirty = false;
  };

  /**
   * 按当前搜索与筛选条件查询个人优化提案列表（兼容后端 SQLite 与纯浏览器 IndexedDB）。
   * @returns {Promise<void>}
   */
  const loadStrategyProposals = async () => {
    const f = state.strategyProposalFilter;
    const effectiveStatus = f.onlyRollbackable ? 'applied' : f.status;
    let res;
    if (isBrowserStorageMode()) {
      res = await state.localClient.queryOptimizations({
        search: f.search.trim(),
        status: effectiveStatus,
        analyzerMode: f.analyzerMode,
        limit: 80
      });
    } else {
      const params = new URLSearchParams();
      if (f.search.trim()) params.set('search', f.search.trim());
      if (effectiveStatus) params.set('status', effectiveStatus);
      if (f.analyzerMode) params.set('analyzerMode', f.analyzerMode);
      params.set('limit', '80');
      res = await apiJson(`/api/strategy/optimizations?${params.toString()}`);
    }
    state.optimizationRuns = Array.isArray(res.items) ? res.items : (Array.isArray(res.runs) ? res.runs : []);
    state.strategyProposalMeta = {
      total: Number.isFinite(res.total) ? res.total : state.optimizationRuns.length,
      statusCounts: res.statusCounts || {}
    };
    renderStrategyProposalsSection();
  };

  /**
   * 并发拉取策略演进中心全部数据并刷新指标带与全部子页签（兼容 SQLite 与浏览器 IndexedDB）。
   * @param {object} [opts] - 可选参数。
   * @param {boolean} [opts.resetManualDraft=false] - 是否重置手动微调草稿至最新生效策略。
   * @returns {Promise<void>}
   */
  const loadStrategyCenter = async ({ resetManualDraft = false } = {}) => {
    try {
      if (isBrowserStorageMode()) {
        const [analyticsRes, activeStrat, versionsRes] = await Promise.all([
          state.localClient.getAnalytics(),
          state.localClient.getActiveStrategy(),
          state.localClient.listStrategies()
        ]);
        await loadAiConfigs();
        state.analytics = analyticsRes;
        state.activeStrategy = activeStrat;
        state.strategyVersions = versionsRes;
      } else {
        const [configsRes, analyticsRes, currentRes, versionsRes] = await Promise.all([
          apiJson('/api/ai/configs'),
          apiJson('/api/analytics'),
          apiJson('/api/strategy/current'),
          apiJson('/api/strategy/versions')
        ]);

        state.aiConfigs = Array.isArray(configsRes.items) ? configsRes.items : [];
        state.aiConfigsLoaded = true;
        state.analytics = analyticsRes;
        state.activeStrategy = currentRes.strategy || currentRes;
        if (Array.isArray(currentRes.immutableLaws)) state.meta.immutableLaws = currentRes.immutableLaws;
        state.strategyVersions = Array.isArray(versionsRes.items) ? versionsRes.items : [];
        if (configsRes.aiStatus) state.aiStatus = configsRes.aiStatus;
      }

      await loadStrategyProposals();
      renderAiConfigLists();
      renderAnalyticsSection();
      renderStrategyControlSection();
      syncManualEditorFromActive(resetManualDraft);
      refreshHeaderStatus();
      if (state.strategyTab === 'skill') {
        await loadSkillHarnesses();
      }
    } catch (err) {
      showToast(`加载策略演进中心失败：${err.message}`);
    }
  };

  /**
   * 渲染策略演进顶部 KPI 指标带及验卦数据洞察拆解卡片。
   * @returns {void}
   */
  const renderAnalyticsSection = () => {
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
      if (!items || !items.length) return '<p class="box-hint" style="margin:0;">暂无已验卦统计样本，可在「卦簿与验卦」回填真实应验记录，或直接切至「手动微调」自主调参。</p>';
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
  };

  /**
   * 渲染个人优化提案搜索统计栏与卡片列表（含手动微调标识、一键撤回与筛选空态）。
   * @returns {void}
   */
  const renderStrategyProposalsSection = () => {
    const strat = state.activeStrategy;
    const f = state.strategyProposalFilter;
    const counts = state.strategyProposalMeta.statusCounts || {};
    const total = state.strategyProposalMeta.total ?? state.optimizationRuns.length;
    const appliedCount = counts.applied ?? 0;
    const proposedCount = counts.proposed ?? 0;
    const rolledBackCount = counts.rolled_back ?? 0;

    const summaryEl = document.getElementById('strategy-opt-result-summary');
    if (summaryEl) {
      summaryEl.textContent = `匹配 ${total} 条（已生效 ${appliedCount} · 待审阅 ${proposedCount} · 已撤回 ${rolledBackCount}）`;
    }
    const quickBtn = document.getElementById('btn-strategy-opt-only-rollbackable');
    if (quickBtn) {
      quickBtn.classList.toggle('is-active', Boolean(f.onlyRollbackable));
      quickBtn.setAttribute('aria-pressed', String(Boolean(f.onlyRollbackable)));
      quickBtn.textContent = `仅看可撤回 (${appliedCount})`;
    }

    const deliveryHint = document.getElementById('strategy-delivery-hint');
    if (deliveryHint) {
      deliveryHint.textContent = getActiveUser()
        ? '支持按编号、摘要、理由、卦号或参数字段搜索，已生效提案可在此一键撤回；管理员下发记录请于「策略版本」查看。'
        : '当前显示本机数据，支持检索与一键撤回；登录云端账号后可同步并查看管理员下发版本。';
    }

    const hasFilters = Boolean(f.search.trim() || f.status || f.analyzerMode || f.onlyRollbackable);
    const runsEl = document.getElementById('optimization-runs-list');
    if (!state.optimizationRuns.length) {
      if (hasFilters) {
        runsEl.innerHTML =
          `<div class="ai-empty-hint">`
          + `未检索到符合条件的个人优化提案。`
          + `<button type="button" class="link-btn btn-strategy-opt-reset-inline">重置筛选条件</button>`
          + `</div>`;
      } else if (state.analytics?.verifiedCount > 0) {
        runsEl.innerHTML =
          `<div class="ai-empty-hint">`
          + `已有验卦反馈。点击上方「生成 AI 诊断优化提案」，或`
          + `<button type="button" class="link-btn btn-open-manual-tune">切至「手动微调」自主调参</button>`
          + `</div>`;
      } else {
        runsEl.innerHTML =
          `<div class="ai-empty-hint">`
          + `尚无提案记录。无需等待验卦样本，可直接`
          + `<button type="button" class="link-btn btn-open-manual-tune">立即手动微调策略</button>`
          + `，或`
          + `<button type="button" class="link-btn btn-open-feedback-ledger">去卦簿填写验卦反馈</button>`
          + `</div>`;
      }
      return;
    }

    runsEl.innerHTML = state.optimizationRuns.map((run) => {
      const isCurrentActive = run.status === 'applied' && run.appliedStrategyId === strat?.id;
      const statusText = run.status === 'rolled_back'
        ? '已撤回'
        : run.status === 'applied'
          ? (isCurrentActive ? '当前生效 · 可撤回' : '已采纳 · 历史版本')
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
      const evidenceIds = Array.isArray(run.evidenceChartIds) ? run.evidenceChartIds : [];
      const warnings = Array.isArray(run.warnings) ? run.warnings : (Array.isArray(run.metrics?.warnings) ? run.metrics.warnings : []);
      const modeLabel = PROPOSAL_SOURCE_LABELS[run.analyzerMode] || (run.analyzerMode === 'ai' ? 'AI 智能诊断' : '本地统计优化器');
      const isManual = run.analyzerMode === 'manual';

      const diffTableHtml = diffs.length
        ? `<div class="opt-diff-table-wrap"><table class="opt-diff-table">`
          + `<thead><tr><th>策略参数项</th><th>原值 → 建议值</th></tr></thead>`
          + `<tbody>${diffs.map((d) => (
            `<tr>`
            + `<td><strong>${escapeHtml(d.label || d.path)}</strong><div class="box-hint mono-input" style="font-size:0.72rem;">${escapeHtml(d.path)}</div></td>`
            + `<td><span class="diff-before">${escapeHtml(formatStrategyParamVal(d.before))}</span><span class="diff-arrow">→</span><span class="diff-after">${escapeHtml(formatStrategyParamVal(d.after))}</span></td>`
            + `</tr>`
          )).join('')}</tbody></table></div>`
        : '<p class="box-hint">本次提案未产生数值参数变更（当前策略已处于合理区间）。</p>';

      let actionBtnsHtml = '';
      if (run.status === 'proposed') {
        actionBtnsHtml = `<div class="opt-btn-group">`
          + `<button type="button" class="btn-primary-sm btn-apply-proposal">采纳生效</button>`
          + `<button type="button" class="btn-ghost btn-reject-proposal">驳回提案</button>`
          + `</div>`;
      } else if (run.status === 'applied') {
        actionBtnsHtml = `<div class="opt-btn-group">`
          + (isCurrentActive
            ? `<button type="button" class="btn-danger-outline btn-xs btn-rollback-proposal">一键撤回</button>`
            : `<button type="button" class="btn-outline btn-xs btn-rollback-proposal" title="若当前已切换更新版本，系统将校验并提示冲突">撤回校验</button>`)
          + `<button type="button" class="btn-outline btn-xs btn-review-versions">查看策略版本</button>`
          + `</div>`;
      }

      return `<article class="opt-run-card is-${escapeHtml(run.status || 'proposed')}" data-run-id="${escapeHtml(run.id)}">`
        + `<div class="opt-run-head">`
        + `<div class="opt-run-head-left">`
        + `<strong>${isManual ? '手动微调提案' : '优化提案'} #${escapeHtml(run.id)}</strong>`
        + `<span class="verify-status-pill ${statusCls}">${statusText}</span>`
        + `<span class="cat-pill${isManual ? ' is-manual-pill' : ''}">${escapeHtml(modeLabel)}</span>`
        + `<span class="box-hint">${isManual ? '免验卦样本' : `分析样本：${escapeHtml(run.sampleCount ?? 0)} 例`}</span>`
        + `</div>`
        + `<span class="box-hint">${escapeHtml(String(run.createdAt || '').slice(0, 19).replace('T', ' '))}</span>`
        + `</div>`
        + (run.diagnosisMarkdown ? `<div class="md-body" style="margin-bottom:9px;">${renderSafeMarkdown(run.diagnosisMarkdown)}</div>` : '')
        + (run.rationale ? `<p class="box-hint" style="margin:0 0 8px;">核心依据：${escapeHtml(run.rationale)}</p>` : '')
        + diffTableHtml
        + (warnings.length ? `<div class="opt-warnings-box"><strong>安全护栏裁剪提醒：</strong>${warnings.map(escapeHtml).join('；')}</div>` : '')
        + `<div class="opt-actions-row">`
        + `<div class="evidence-id-list">`
        + (isManual
          ? '<span class="box-hint">来源：用户自主策略微调</span>'
          : `<span class="box-hint">引用验卦：</span>`
            + (evidenceIds.length
              ? evidenceIds.map((cid) => `<button type="button" class="link-btn btn-open-evidence" data-evidence-id="${escapeHtml(cid)}">${escapeHtml(cid)}</button>`).join('')
              : '<span class="box-hint">无</span>'))
        + `</div>`
        + actionBtnsHtml
        + `</div>`
        + `</article>`;
    }).join('');
  };

  /**
   * 渲染当前策略参数卡、古法铁律锁定区、提案列表与版本演进时间线。
   * @returns {void}
   */
  const renderStrategyControlSection = () => {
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
    const catPrefText = Object.keys(catPref).length
      ? Object.entries(catPref).map(([k, m]) => `${catNameMap.get(k) || k}→${ENUM_LABELS[m] || m}`).join('、')
      : '沿用用户自选';

    document.getElementById('current-strategy-panel').innerHTML =
      `<div class="version-head">`
      + `<div>`
      + `<span class="school-pill">当前生效 · v${escapeHtml(strat?.version || 1)}</span>`
      + `<strong style="margin-left:8px;font-family:var(--font-serif);font-size:1rem;">${escapeHtml(strat?.name || '正统基线策略 v1')}</strong>`
      + `</div>`
      + `<div class="opt-btn-group">`
      + `<span class="box-hint">${escapeHtml(CREATOR_LABELS[strat?.createdBy] || strat?.createdBy || 'system')}</span>`
      + `<button type="button" class="btn-primary-sm btn-xs btn-goto-manual-tune">手动微调此策略</button>`
      + `</div>`
      + `</div>`
      + (strat?.changeSummary ? `<p class="box-hint" style="margin:4px 0 8px;">变更摘要：${escapeHtml(strat.changeSummary)}</p>` : '')
      + `<div class="param-group-grid">`
      + `<div class="param-group-box"><h4>起卦策略倾向</h4><ul class="param-kv-list">`
      + `<li><span>默认流派</span><span class="param-kv-val">${escapeHtml(formatStrategyParamVal(cast.defaultMode || 'liuyao'))}</span></li>`
      + `<li><span>子时换日</span><span class="param-kv-val">${escapeHtml(formatStrategyParamVal(cast.defaultDayBoundary || 'zi_23'))}</span></li>`
      + `<li><span>真太阳时默认</span><span class="param-kv-val">${escapeHtml(formatStrategyParamVal(Boolean(cast.defaultUseTrueSolarTime)))}</span></li>`
      + `<li><span>占类流派推荐</span><span class="param-kv-val">${escapeHtml(catPrefText)}</span></li>`
      + `</ul></div>`
      + `<div class="param-group-box"><h4>六爻解卦权重与口径</h4><ul class="param-kv-list">`
      + `<li><span>月建 / 日辰 / 动爻</span><span class="param-kv-val">${escapeHtml(`${ly.monthWeight ?? 1} / ${ly.dayWeight ?? 1} / ${ly.movingLineWeight ?? 1.2}`)}</span></li>`
      + `<li><span>旬空 / 月破 / 暗动</span><span class="param-kv-val">${escapeHtml(`${ly.xunkongPenalty ?? 1} / ${ly.yuepoPenalty ?? 1} / ${ly.andongBonus ?? 1}`)}</span></li>`
      + `<li><span>世应权重 / 神煞展开</span><span class="param-kv-val">${escapeHtml(`${ly.shiYingWeight ?? 1} / ${formatStrategyParamVal(Boolean(ly.includeShenshaInPrompt))}`)}</span></li>`
      + `<li><span>应期偏向 / 古籍优先</span><span class="param-kv-val">${escapeHtml(`${formatStrategyParamVal(ly.yingqiBias || 'balanced')} · ${formatStrategyParamVal(ly.strictClassicPriority || 'zengshan')}`)}</span></li>`
      + `</ul></div>`
      + `<div class="param-group-box"><h4>梅花与周易策略</h4><ul class="param-kv-list">`
      + `<li><span>梅花 结局/互卦/卦气</span><span class="param-kv-val">${escapeHtml(`${mh.outcomeWeight ?? 1.6} / ${mh.processWeight ?? 1} / ${mh.seasonalQiWeight ?? 1.2}`)}</span></li>`
      + `<li><span>外应互参 / 错综旁通</span><span class="param-kv-val">${escapeHtml(`${formatStrategyParamVal(mh.useExternalOmen !== false)} / ${formatStrategyParamVal(mh.includeCuoZong !== false)}`)}</span></li>`
      + `<li><span>古筮 象传 / 高岛语境</span><span class="param-kv-val">${escapeHtml(`${formatStrategyParamVal(zy.emphasizeXiangzhuan !== false)} / ${formatStrategyParamVal(zy.gaodaoModernContext !== false)}`)}</span></li>`
      + `</ul></div>`
      + `<div class="param-group-box"><h4>AI 解卦风格配置</h4><ul class="param-kv-list">`
      + `<li><span>断语直白度</span><span class="param-kv-val">${escapeHtml(formatStrategyParamVal(aiStyle.directness || 'balanced'))}</span></li>`
      + `<li><span>古籍引证深度</span><span class="param-kv-val">${escapeHtml(formatStrategyParamVal(aiStyle.classicalCitationDepth || 'standard'))}</span></li>`
      + `<li><span>重点强调模块</span><span class="param-kv-val">${escapeHtml(aiStyle.structureEmphasis?.length ? aiStyle.structureEmphasis.join('、') : '标准全项')}</span></li>`
      + `</ul></div>`
      + `</div>`
      + `<div style="margin-top:11px;"><div class="field-label">已生效经验准则（${guidelines.length} 条）</div>`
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
        : '<p class="box-hint" style="margin:0;">当前尚未添加自定义经验准则，可在「手动微调」直接录入或通过验卦优化自动沉淀。</p>')
      + `</div>`;

    const laws = state.meta.immutableLaws || [];
    document.getElementById('immutable-laws-box').innerHTML =
      `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">`
      + `<h3 class="sub-block-title" style="margin:0;color:var(--cinnabar);">不可篡改古法铁律锁定区</h3>`
      + `<span class="mini-seal">古法<br>锁定</span>`
      + `</div>`
      + `<p class="box-hint" style="margin:6px 0 0;">以下易学根基受代码层安全护栏硬性锁死，无论 AI 优化还是手动微调均绝不触碰古法红线：</p>`
      + `<ol class="immutable-laws-list">${laws.map((law) => `<li>${escapeHtml(law)}</li>`).join('')}</ol>`;

    renderStrategyProposalsSection();

    document.getElementById('strategy-versions-list').innerHTML = state.strategyVersions.map((ver) => {
      const evIds = Array.isArray(ver.evidenceChartIds) ? ver.evidenceChartIds : [];
      const creatorLabel = CREATOR_LABELS[ver.createdBy] || ver.createdBy || 'system';
      return `<div class="version-timeline-item${ver.isActive ? ' is-active-version' : ''}" data-version-id="${escapeHtml(ver.id)}">`
        + `<div class="version-head">`
        + `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;">`
        + `<span class="strategy-mini-badge">v${escapeHtml(ver.version)}</span>`
        + `<strong>${escapeHtml(ver.name)}</strong>`
        + (ver.isActive ? '<span class="verify-status-pill is-accurate">当前生效</span>' : '')
        + `<span class="box-hint">来源：${escapeHtml(creatorLabel)}</span>`
        + `</div>`
        + `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;">`
        + `<span class="box-hint">${escapeHtml(String(ver.createdAt || '').slice(0, 19).replace('T', ' '))}</span>`
        + `<button type="button" class="btn-outline btn-xs btn-load-version-tune">载入微调</button>`
        + (!ver.isActive ? `<button type="button" class="btn-outline btn-xs btn-rollback-version">一键回滚激活</button>` : '')
        + `</div>`
        + `</div>`
        + (ver.changeSummary ? `<div style="font-size:0.83rem;margin-bottom:3px;">${escapeHtml(ver.changeSummary)}</div>` : '')
        + (ver.rationale ? `<div class="box-hint">${escapeHtml(ver.rationale)}${evIds.length ? `（依据 ${evIds.length} 例验卦）` : ''}</div>` : '')
        + `<details class="version-snapshot-details"><summary class="version-snapshot-summary">展开参数快照</summary>${buildVersionSnapshotHtml(ver.config, escapeHtml, formatStrategyParamVal)}</details>`
        + `</div>`;
    }).join('');
  };

  /**
   * 触发个人 AI/统计验卦策略优化（对接 `POST /api/strategy/optimize` 或离线统计优化器）。
   * @param {boolean} apply - true 表示诊断后立即创建新版本并生效，false 表示生成提案待审阅。
   * @returns {Promise<void>}
   */
  const runStrategyOptimize = async (apply) => {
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
        statusEl.textContent = res.message || '请先在「卦簿与验卦」完成至少 1 条验卦反馈，或直接切换至「手动微调」自主调参。';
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
      await loadStrategyCenter({ resetManualDraft: Boolean(apply) });
      if (apply) syncCastDefaultsFromStrategy({ applyMode: false });
      scheduleAutoSync('strategy-optimize');
    } catch (err) {
      statusEl.textContent = `策略优化提示：${err.message}`;
      showToast(`策略优化失败：${err.message}`);
    } finally {
      btnPropose.disabled = false;
      btnApply.disabled = false;
    }
  };

  /**
   * 提交个人手动策略微调（无需验卦样本，支持立即生效并留存可撤回提案，或生成待审阅提案）。
   * @param {boolean} apply - true 表示立即保存并激活，false 表示保存为待审阅提案。
   * @returns {Promise<void>}
   */
  const submitManualStrategyTune = async (apply) => {
    const ed = ensureManualEditor();
    if (!ed) return;
    const snap = ed.getState();
    const statusEl = document.getElementById('strategy-manual-status-msg');
    if (!snap.hasChanges) {
      statusEl.classList.remove('is-hidden');
      statusEl.textContent = '当前参数与生效基线完全一致，请先调整至少一项参数后再保存。';
      showToast('尚未修改任何策略参数');
      return;
    }

    const name = document.getElementById('strategy-tune-name').value.trim() || undefined;
    const changeSummary = document.getElementById('strategy-tune-summary').value.trim() || undefined;
    const rationale = document.getElementById('strategy-tune-rationale').value.trim() || undefined;
    const btnApply = document.getElementById('btn-strategy-manual-apply');
    const btnPropose = document.getElementById('btn-strategy-manual-propose');

    btnApply.disabled = true;
    btnPropose.disabled = true;
    statusEl.classList.remove('is-hidden');
    statusEl.textContent = apply ? '正在校验古法铁律并保存生效新策略版本…' : '正在生成手动策略微调提案…';

    try {
      let res;
      if (apply) {
        res = isBrowserStorageMode()
          ? await state.localClient.updateCurrentStrategy({
              patch: snap.patch,
              name,
              changeSummary,
              rationale,
              recordProposal: true
            })
          : await apiJson('/api/strategy/current', {
              patch: snap.patch,
              name,
              changeSummary,
              rationale,
              recordProposal: true
            }, 'PUT');
      } else {
        res = isBrowserStorageMode()
          ? await state.localClient.createManualLocalProposal({
              patch: snap.patch,
              name,
              changeSummary,
              rationale,
              apply: false
            })
          : await apiJson('/api/strategy/manual', {
              patch: snap.patch,
              name,
              changeSummary,
              rationale,
              apply: false
            });
      }

      document.getElementById('strategy-tune-name').value = '';
      document.getElementById('strategy-tune-summary').value = '';
      document.getElementById('strategy-tune-rationale').value = '';
      manualEditorDirty = false;

      const diffLen = Array.isArray(res.diff) ? res.diff.length : (Array.isArray(res.run?.diff) ? res.run.diff.length : snap.diff.length);
      if (apply) {
        const verNum = res.strategy?.version || res.appliedStrategy?.version || '';
        const runId = res.run?.id ? `（提案 #${res.run.id} 可随时检索撤回）` : '';
        statusEl.textContent = `已保存并激活策略 v${verNum}，共调整 ${diffLen} 项参数${runId}。`;
        showToast(`手动微调已生效：策略 v${verNum}`);
      } else {
        statusEl.textContent = `手动微调提案 #${res.run?.id ?? ''} 已生成（${diffLen} 项参数调整），可前往「验卦洞察与提案」审阅并一键采纳。`;
        showToast(`已生成手动微调提案 #${res.run?.id ?? ''}`);
      }

      await loadStrategyCenter({ resetManualDraft: true });
      if (apply) syncCastDefaultsFromStrategy({ applyMode: false });
      scheduleAutoSync('strategy-manual');
    } catch (err) {
      statusEl.textContent = `保存手动微调失败：${err.message}`;
      showToast(`保存手动微调失败：${err.message}`);
    } finally {
      const latest = ed.getState();
      btnApply.disabled = !latest.hasChanges;
      btnPropose.disabled = !latest.hasChanges;
    }
  };

  /**
   * 重置个人提案搜索与多维筛选条件并重新加载列表。
   * @returns {Promise<void>}
   */
  const resetProposalFilters = async () => {
    state.strategyProposalFilter = { search: '', status: '', analyzerMode: '', onlyRollbackable: false };
    document.getElementById('strategy-opt-search').value = '';
    document.getElementById('strategy-opt-status-filter').value = '';
    document.getElementById('strategy-opt-source-filter').value = '';
    await loadStrategyProposals();
  };

  /**
   * 绑定策略演进中心全部交互事件（优化触发、手动微调、提案检索/采纳/驳回/撤回、版本时间线）。
   * @returns {void}
   */
  const bindStrategyEvents = () => {
    document.getElementById('btn-refresh-analytics').addEventListener('click', () => loadStrategyCenter());
    document.getElementById('btn-opt-propose').addEventListener('click', () => runStrategyOptimize(false));
    document.getElementById('btn-opt-apply').addEventListener('click', () => runStrategyOptimize(true));

    // 个人优化提案搜索与筛选条
    document.getElementById('strategy-opt-search').addEventListener('input', (evt) => {
      state.strategyProposalFilter.search = evt.target.value;
      window.clearTimeout(proposalSearchTimer);
      proposalSearchTimer = window.setTimeout(() => loadStrategyProposals(), 180);
    });
    document.getElementById('strategy-opt-status-filter').addEventListener('change', (evt) => {
      state.strategyProposalFilter.status = evt.target.value;
      if (evt.target.value !== 'applied') state.strategyProposalFilter.onlyRollbackable = false;
      loadStrategyProposals();
    });
    document.getElementById('strategy-opt-source-filter').addEventListener('change', (evt) => {
      state.strategyProposalFilter.analyzerMode = evt.target.value;
      loadStrategyProposals();
    });
    document.getElementById('btn-strategy-opt-only-rollbackable').addEventListener('click', () => {
      const next = !state.strategyProposalFilter.onlyRollbackable;
      state.strategyProposalFilter.onlyRollbackable = next;
      document.getElementById('strategy-opt-status-filter').value = next ? 'applied' : state.strategyProposalFilter.status;
      loadStrategyProposals();
    });
    document.getElementById('btn-strategy-opt-filter-reset').addEventListener('click', () => resetProposalFilters());

    // 手动策略微调工具栏
    document.getElementById('strategy-tune-base-select').addEventListener('change', (evt) => {
      const val = evt.target.value;
      const ed = ensureManualEditor();
      if (!ed) return;
      if (val === 'active') {
        ed.resetToBaseline();
        showToast('已恢复为当前生效策略参数');
      } else if (val === 'default') {
        ed.resetToDefault();
        showToast('已载入系统出厂古法默认参数（可对照 Diff 后保存）');
      } else if (val.startsWith('ver:')) {
        const verId = Number(val.slice(4));
        const ver = state.strategyVersions.find((v) => Number(v.id) === verId);
        if (ver) {
          ed.loadConfig(ver.config);
          showToast(`已载入历史版本 v${ver.version} 的参数至编辑草稿`);
        }
      }
    });
    document.getElementById('btn-strategy-manual-reset-active').addEventListener('click', () => {
      const ed = ensureManualEditor();
      if (!ed) return;
      ed.resetToBaseline();
      document.getElementById('strategy-tune-base-select').value = 'active';
      showToast('已还原全部未保存微调');
    });
    document.getElementById('btn-strategy-manual-reset-default').addEventListener('click', () => {
      const ed = ensureManualEditor();
      if (!ed) return;
      ed.resetToDefault();
      document.getElementById('strategy-tune-base-select').value = 'default';
      showToast('已载入出厂默认参数，确认 Diff 后点击保存即可生效');
    });
    document.getElementById('btn-strategy-manual-apply').addEventListener('click', () => submitManualStrategyTune(true));
    document.getElementById('btn-strategy-manual-propose').addEventListener('click', () => submitManualStrategyTune(false));

    // 当前策略卡 → 手动微调入口
    document.getElementById('current-strategy-panel').addEventListener('click', (evt) => {
      if (evt.target.closest('.btn-goto-manual-tune')) {
        switchStrategyTab('tune');
      }
    });

    // 提案卡片操作委托（采纳 / 驳回 / 一键撤回 / 查看版本 / 跳微调）
    document.getElementById('optimization-runs-list').addEventListener('click', async (evt) => {
      if (evt.target.closest('.btn-open-feedback-ledger')) {
        switchView('ledger');
        return;
      }
      if (evt.target.closest('.btn-open-manual-tune')) {
        switchStrategyTab('tune');
        return;
      }
      if (evt.target.closest('.btn-strategy-opt-reset-inline')) {
        await resetProposalFilters();
        return;
      }
      if (evt.target.closest('.btn-review-versions')) {
        switchStrategyTab('versions');
        document.querySelector('[data-strategy-tab="versions"]')?.focus();
        return;
      }

      const card = evt.target.closest('[data-run-id]');
      if (!card) return;
      const runId = Number(card.dataset.runId);

      if (evt.target.closest('.btn-rollback-proposal')) {
        const confirmed = await openConfirmDialog({
          title: `撤回提案 #${runId}？`,
          message: `确定要撤回提案 #${runId} 并恢复至该提案生效前的策略版本吗？`,
          detail: '不会删除历史卦录或历史版本记录；若当前已切换为其他更新版本，系统将拒绝覆盖并提示冲突。',
          confirmText: '确认撤回',
          danger: true
        });
        if (!confirmed) return;
        const btn = evt.target.closest('.btn-rollback-proposal');
        btn.disabled = true;
        try {
          const res = isBrowserStorageMode()
            ? await state.localClient.rollbackLocalOptimization(runId)
            : await apiJson(`/api/strategy/optimizations/${runId}/rollback`, {});
          const restoredVer = res.activeStrategy?.version || res.restoredStrategy?.version || '';
          showToast(`提案 #${runId} 已撤回，策略恢复为 v${restoredVer}`);
          await loadStrategyCenter({ resetManualDraft: true });
          syncCastDefaultsFromStrategy({ applyMode: false });
          scheduleAutoSync('strategy-proposal-rollback');
        } catch (err) {
          showToast(`撤回提案失败：${err.message}`);
          btn.disabled = false;
        }
        return;
      }

      if (evt.target.closest('.btn-apply-proposal')) {
        try {
          const res = isBrowserStorageMode()
            ? await state.localClient.applyLocalOptimization(runId)
            : await apiJson(`/api/strategy/optimizations/${runId}/apply`, {});
          const verNum = res.appliedStrategy?.version || res.strategy?.version || '';
          showToast(`提案 #${runId} 已采纳并激活为 v${verNum}`);
          await loadStrategyCenter({ resetManualDraft: true });
          syncCastDefaultsFromStrategy({ applyMode: false });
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

    // 策略版本时间线委托（载入微调 / 一键回滚激活）
    document.getElementById('strategy-versions-list').addEventListener('click', async (evt) => {
      const item = evt.target.closest('[data-version-id]');
      if (!item) return;
      const verId = Number(item.dataset.versionId);
      const verObj = state.strategyVersions.find((v) => Number(v.id) === verId);

      if (evt.target.closest('.btn-load-version-tune')) {
        const ed = ensureManualEditor();
        if (ed && verObj) {
          ed.loadConfig(verObj.config);
          switchStrategyTab('tune');
          const baseSelect = document.getElementById('strategy-tune-base-select');
          if (baseSelect) baseSelect.value = verObj.isActive ? 'active' : `ver:${verObj.id}`;
          showToast(`已将策略 v${verObj.version} 载入手动微调工作台`);
        }
        return;
      }

      if (!evt.target.closest('.btn-rollback-version')) return;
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
        await loadStrategyCenter({ resetManualDraft: true });
        syncCastDefaultsFromStrategy({ applyMode: false });
        scheduleAutoSync('strategy-rollback');
      } catch (err) {
        showToast(`回滚失败：${err.message}`);
      }
    });
  };

  return {
    loadStrategyCenter,
    loadStrategyProposals,
    renderAnalyticsSection,
    renderStrategyControlSection,
    renderStrategyProposalsSection,
    runStrategyOptimize,
    syncManualEditorFromActive,
    bindStrategyEvents
  };
}
