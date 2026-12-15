/**
 * @fileoverview 视图二「排盘解卦工作台」、AI 深度解卦流式对话、小白验卦表单与经文双向高亮控制器（纯原生 ESM）。
 */

import { renderHexagramSvg, renderInlineYaoSvg } from './hexagram-svg.js';
import {
  buildOfflineLocalInterpretation,
  FEEDBACK_TAG_GUIDE,
  FEEDBACK_TAGS_BY_MODE,
  OFFLINE_PROVIDER_PRESETS,
  streamBrowserDirectAi
} from './offline-engine.js';

/**
 * 创建视图二「排盘解卦工作台」业务控制器。
 *
 * @param {object} ctx - 主应用注入的共享状态与工具方法集合。
 * @returns {object} 工作台渲染、AI 解卦、验卦反馈与经文高亮方法集合。
 */
export function createWorkbenchController(ctx) {
  const {
    state,
    SCHOOL_CONFIG,
    LINE_NAMES_ZH,
    OUTCOME_LABELS,
    TIMING_LABELS,
    REASONING_LABELS,
    POSITIVE_FEEDBACK_TAGS,
    REDUNDANT_TIMING_TAGS,
    FEEDBACK_TAG_GROUPS,
    FEEDBACK_ADVANCED_TAGS,
    FEEDBACK_TAG_SUBTITLES,
    DEFAULT_FEEDBACK_TAGS,
    isBrowserStorageMode,
    getStorageLabel,
    isUserCustomAiAllowed,
    escapeHtml,
    formatTokenShort,
    renderSafeMarkdown,
    apiJson,
    showToast,
    showAppConfirm,
    notifyRateLimit,
    handleAuthExpiredSession,
    saveStoragePrefs,
    updateConnectionStatusUi,
    loadAiConfigs,
    scheduleAutoSync,
    renderLedgerMasterList,
    loadAdminOverviewOnly,
    loadAdminReadings,
    loadAdminUsers
  } = ctx;

  /**
   * 渲染京房纳甲六爻专属左侧排盘表与右侧总断/用神/应期区。
   * @param {object} chart - 完整盘面对象。
   * @returns {void}
   */
  const renderLiuyaoSection = (chart) => {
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
  };

  /**
   * 渲染梅花易数专属左侧体用生克图谱与右侧三段演变/应期区。
   * @param {object} chart - 完整盘面对象。
   * @returns {void}
   */
  const renderMeihuaSection = (chart) => {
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
  };

  /**
   * 渲染周易古筮（朱熹《易学启蒙》变占七法）专属导航与解卦区。
   * @param {object} chart - 完整盘面对象。
   * @returns {void}
   */
  const renderZhouyiSection = (chart) => {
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
  };

  /**
   * 渲染工作台右侧「AI 宗师直解」子页签内容、现代模型参数微标、流式中止控制与历史对话。
   * @returns {void}
   */
  const renderAiReadingPanel = () => {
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
  };

  /**
   * 调用 POST /api/ai/interpret 执行 SSE 流式或本地兜底解卦与同盘追问，支持 AbortController 实时停止生成。
   * @param {object} [options] - 解卦选项。
   * @param {string} [options.followUpQuestion] - 同盘追问内容。
   * @param {boolean} [options.allowLocalFallback=false] - 无外部 AI 时是否允许本地策略推演。
   * @returns {Promise<void>}
   */
  const runAiInterpretation = async ({ followUpQuestion = '', allowLocalFallback = false } = {}) => {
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
      } else if (!state.storagePrefs.token && state.storagePrefs.accessPassToken && (!state.storagePrefs.accessPassServer || state.storagePrefs.accessPassServer === window.location.origin)) {
        reqHeaders['X-Access-Pass'] = state.storagePrefs.accessPassToken;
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
  };

  /**
   * 构建结构化验卦反馈表单 HTML（复用于工作台快捷验卦、卦簿右侧详情与管理后台数据稽核）。
   * @param {string} chartId - 对应卦盘唯一编号。
   * @param {object|null} verification - 已有验卦反馈对象。
   * @param {string} [adminOwnerId=''] - 若非空则表示管理员代编辑目标用户卦录。
   * @param {string} [mode=''] - 当前卦盘所属流派（liuyao / meihua / zhouyi），用于按流派筛选专属验卦标签。
   * @returns {string} 验卦表单 HTML 字符串。
   */
  const buildVerifyFormHtml = (chartId, verification, adminOwnerId = '', mode = '') => {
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
  };

  /**
   * 渲染工作台右侧「快捷验卦」子页签内容与页签徽标。
   * @returns {void}
   */
  const renderQuickVerifyPanel = () => {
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
  };

  /**
   * 收集结构化验卦表单字段并调用 PUT /api/readings/:chartId/verify 保存至 SQLite，同步更新工作台与卦簿主从双栏。
   * @param {HTMLElement} formBox - `.verify-form-box` 容器节点。
   * @param {string} chartId - 对应卦盘唯一编号。
   * @returns {Promise<void>}
   */
  const submitVerificationForm = async (formBox, chartId) => {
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
  };

  /**
   * 渲染工作台右侧「周易原典」子页签内容（本卦/变卦/互卦切换与动爻高亮）。
   * @param {object} chart - 完整盘面对象。
   * @returns {void}
   */
  const renderScripturesPanel = (chart) => {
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
  };

  /**
   * 统一激活或清除工作台「左盘右断」双向爻位高亮，按需平滑滚动左侧粘性排盘区至对应爻位。
   * @param {number[]} positions - 需高亮的爻位数组（1..6）；空数组则清空高亮。
   * @param {boolean} [scrollLeft=false] - 是否将左侧粘性卦盘平滑滚至对应爻位。
   * @returns {void}
   */
  const applyLineHighlights = (positions, scrollLeft = false) => {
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
  };

  /**
   * 为「左盘右断」工作台绑定双向悬停与点击锁定高亮事件（右侧点击同步平滑定位左侧对应爻位）。
   * @returns {void}
   */
  const bindBidirectionalHighlight = () => {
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
  };

  /**
   * 渲染完整「排盘解卦」工作台（顶部时空与快捷条 + 左盘粘性三卦与专派盘面 + 右断四子页签与双向联动）。
   * @param {object} chart - 完整卦盘对象。
   * @returns {void}
   */
  const renderWorkbench = (chart) => {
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
  };

  return {
    renderWorkbench,
    renderAiReadingPanel,
    runAiInterpretation,
    buildVerifyFormHtml,
    renderQuickVerifyPanel,
    submitVerificationForm,
    renderScripturesPanel,
    applyLineHighlights,
    bindBidirectionalHighlight
  };
}
