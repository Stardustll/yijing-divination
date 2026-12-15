/**
 * @fileoverview 策略演进第 4 子页签「本机 Harness Skill 一键安装中心」控制器（纯原生 ESM）。
 */

/**
 * 创建本机 Harness Skill 安装中心业务控制器。
 *
 * @param {object} ctx - 主应用注入的上下文依赖对象。
 * @returns {object} Skill 安装中心方法集合。
 */
export function createSkillController(ctx) {
  const { state, apiJson, escapeHtml, showToast } = ctx;

  /**
   * 根据 `state.skillData` 渲染本机 Harness 卡片网格、状态徽章与 `--selfcheck` 校验结果。
   * @returns {void}
   */
  const renderSkillHarnessPanel = () => {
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
  };

  /**
   * 扫描本机已安装的常用 AI Harness 工具目录并渲染一键安装面板。
   * @returns {Promise<void>}
   */
  const loadSkillHarnesses = async () => {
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
  };

  /**
   * 调用 POST /api/skill/install 批量或单个安装自包含易学 Skill 并回显 `--selfcheck` 结果。
   * @param {object} options - 安装参数（targets 数组或 customDir）。
   * @returns {Promise<void>}
   */
  const installSkillTargets = async ({ targets, customDir = '' } = {}) => {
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
  };

  /**
   * 调用 POST /api/skill/uninstall 精准卸载指定 Harness 中的 Skill 副本。
   * @param {string} targetId - Harness ID。
   * @returns {Promise<void>}
   */
  const uninstallSkillTarget = async (targetId) => {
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
  };

  return {
    loadSkillHarnesses,
    renderSkillHarnessPanel,
    installSkillTargets,
    uninstallSkillTarget
  };
}
