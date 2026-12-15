/**
 * @fileoverview 视图三「六十四卦典籍藏经阁」与视图四「卦簿与验卦主从双栏」控制器（纯原生 ESM）。
 */

import { renderHexagramSvg, renderInlineYaoSvg } from './hexagram-svg.js';
import { getOfflineHexagramDetail } from './offline-engine.js';

/**
 * 创建藏经阁与卦簿管理业务控制器。
 *
 * @param {object} ctx - 主应用注入的上下文依赖对象。
 * @returns {object} 藏经阁与卦簿操作方法集合。
 */
export function createLedgerController(ctx) {
  const {
    state,
    LEGACY_LEDGER_STORAGE_KEY,
    SCHOOL_CONFIG,
    LINE_NAMES_ZH,
    OUTCOME_LABELS,
    isBrowserStorageMode,
    getStorageLabel,
    escapeHtml,
    apiJson,
    showToast,
    switchView,
    renderWorkbench,
    buildVerifyFormHtml
  } = ctx;

  /**
   * 渲染六十四卦典籍藏经阁筛选网格。
   * @returns {void}
   */
  const renderLibraryGrid = () => {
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
  };

  /**
   * 查询并展示藏经阁中单卦的完整经传原文与静态纳甲六爻盘。
   * @param {number} num - 文王序卦号（1..64）。
   * @returns {Promise<void>}
   */
  const openLibraryHexagram = async (num) => {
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
  };

  /**
   * 检测旧版浏览器 localStorage 是否存有未迁移历史卦录，并控制迁移提示条显隐。
   * @returns {Array<object>} 检出的旧卦录数组。
   */
  const checkLegacyLocalLedger = () => {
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
  };

  /**
   * 渲染卦簿左侧紧凑列表并同步高亮当前选中卦录。
   * @returns {void}
   */
  const renderLedgerMasterList = () => {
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
  };

  /**
   * 渲染卦簿右侧固定详情与结构化验卦复盘工作栏。
   * @param {string|null} chartId - 选中的卦盘唯一编号。
   * @returns {void}
   */
  const renderLedgerDetail = (chartId) => {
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
  };

  /**
   * 按筛选条件拉取卦簿列表并刷新主从双栏视图（兼容后端 SQLite 与纯浏览器 IndexedDB）。
   * @returns {Promise<void>}
   */
  const loadLedgerReadings = async () => {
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
  };

  /**
   * 加载指定编号的完整卦盘、历史 AI 对话与验卦记录并切换至工作台（兼容 SQLite 与浏览器 IndexedDB）。
   * @param {string} chartId - 卦盘唯一编号。
   * @returns {Promise<void>}
   */
  const openSavedReading = async (chartId) => {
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
  };

  return {
    renderLibraryGrid,
    openLibraryHexagram,
    checkLegacyLocalLedger,
    renderLedgerMasterList,
    renderLedgerDetail,
    loadLedgerReadings,
    openSavedReading
  };
}
