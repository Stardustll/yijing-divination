import { PROVIDER_PRESETS } from '../ai/provider.mjs';
import {
  compareIsoTime,
  DEFAULT_OWNER,
  formatAiConfigRow,
  formatStrategyRow,
  formatVerificationRow,
  LEGACY_STATUS_MAP,
  VALID_OUTCOMES,
  VALID_REASONING_EFFORTS,
  VALID_TIMING
} from './schema.mjs';

/**
 * 构建跨端云同步状态、桌面端账号归属锁定、增量快照导出与 Last-Write-Wins 合并仓储。
 *
 * @param {object} deps 仓储依赖
 * @param {import('node:sqlite').DatabaseSync} deps.sqlite SQLite 连接实例
 * @param {(fn: () => any) => any} deps.runInTransaction 事务执行器
 * @param {() => string} deps.nextTimestamp 单调递增 ISO 时间戳生成器
 * @param {boolean} deps.legacyTempNotNull 旧版 ai_configs.temperature 是否存在 NOT NULL 约束
 * @param {(ownerId?: string) => void} deps.ensureOwnerBaselineStrategy 租户基线策略确保器
 * @param {(ownerId?: string) => object} deps.getActiveStrategy 租户当前激活策略读取器
 * @param {(ownerId: string) => object|null} deps.getStrategyDeployment 租户部署回执读取器
 * @param {(plaintext: string) => string} deps.encryptSecret 静态加密函数（用于写入同步来的 API Key）
 * @returns {object} 同步仓储方法集合
 */
export function createSyncRepo({
  sqlite,
  runInTransaction,
  nextTimestamp,
  legacyTempNotNull,
  ensureOwnerBaselineStrategy,
  getActiveStrategy,
  getStrategyDeployment,
  encryptSecret,
  decryptSecret = (val) => val,
  masterKey = undefined
}) {
  const getSyncState = ({ includeToken = false } = {}) => {
    const row = sqlite.prepare('SELECT * FROM sync_state WHERE id = 1').get();
    const binding = sqlite.prepare('SELECT * FROM desktop_sync_owner WHERE id=1').get();
    if (!row) {
      const empty = {
        connected: false,
        remoteUrl: '',
        user: null,
        lastSyncedAt: null,
        autoSync: true,
        syncAiKeys: true,
        keyBackfillDone: false,
        aiConfigsSyncedAt: '',
        updatedAt: null
      };
      if (includeToken) empty.authToken = '';
      return empty;
    }
    const user = row.user_json ? JSON.parse(row.user_json) : null;
    const state = {
      connected: Boolean(!binding.legacy_unverified && row.auth_token && binding.remote_url
        && binding.remote_url === row.remote_url && binding.user_id === user?.id),
      remoteUrl: row.remote_url || '',
      user,
      lastSyncedAt: row.last_synced_at || null,
      autoSync: Boolean(row.auto_sync),
      // 字段保留兼容，传输行为已固定为包含 Key
      syncAiKeys: true,
      keyBackfillDone: Boolean(row.key_backfill_done),
      aiConfigsSyncedAt: row.ai_configs_synced_at || '',
      updatedAt: row.updated_at || null
    };
    if (includeToken) {
      try {
        state.authToken = row.auth_token ? decryptSecret(row.auth_token) : '';
      } catch {
        state.authToken = '';
      }
    }
    return state;
  };

  const checkDesktopSyncDestination = (remoteUrl, userId) => {
    const binding = sqlite.prepare('SELECT * FROM desktop_sync_owner WHERE id=1').get();
    if (binding.legacy_unverified) {
      throw new Error('旧数据库无法确认是否含多个账号的数据，已停止同步。请保留原库，使用新的数据库连接远程账号。');
    }
    if (binding.remote_url && (binding.remote_url !== remoteUrl || (userId !== undefined && binding.user_id !== userId))) {
      throw new Error('此数据库已绑定其他服务器或账号。请使用独立数据库连接新账号；原有数据和连接均已保留。');
    }
    return Boolean(binding.remote_url);
  };

  const setSyncState = (patch = {}) => runInTransaction(() => {
    const cur = getSyncState({ includeToken: true });
    const remoteUrl = patch.remoteUrl !== undefined ? String(patch.remoteUrl || '').trim() : cur.remoteUrl;
    const user = patch.user !== undefined ? patch.user : cur.user;
    const authToken = patch.authToken !== undefined ? String(patch.authToken || '').trim() : cur.authToken;
    if (!remoteUrl || typeof user?.id !== 'string' || !user.id.trim() || !authToken) {
      throw new Error('远程同步缺少有效的账号标识或会话');
    }
    if (!checkDesktopSyncDestination(remoteUrl, user.id)) {
      if (patch.claimLocalData !== true && sqlite.prepare(`
        SELECT 1 WHERE EXISTS(SELECT 1 FROM readings WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM ai_configs WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM ai_interpretations WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM verifications WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM optimization_runs WHERE owner_id='local')
          OR EXISTS(SELECT 1 FROM strategy_profiles WHERE owner_id='local'
            AND (version != 1 OR created_by != 'system' OR updated_at IS NOT created_at))
      `).get()) {
        throw new Error('本机已有离线数据，首次同步请明确勾选合并本机数据，或使用新的数据库。');
      }
      sqlite.prepare('UPDATE desktop_sync_owner SET remote_url=?, user_id=? WHERE id=1').run(remoteUrl, user.id);
    }
    const lastSyncedAt = patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : cur.lastSyncedAt;
    const autoSync = patch.autoSync !== undefined ? (patch.autoSync ? 1 : 0) : (cur.autoSync ? 1 : 0);
    const syncAiKeys = patch.syncAiKeys !== undefined ? (patch.syncAiKeys ? 1 : 0) : (cur.syncAiKeys ? 1 : 0);
    const keyBackfillDone = patch.keyBackfillDone !== undefined ? (patch.keyBackfillDone ? 1 : 0) : (cur.keyBackfillDone ? 1 : 0);
    const aiConfigsSyncedAt = patch.aiConfigsSyncedAt !== undefined ? String(patch.aiConfigsSyncedAt || '').trim() : (cur.aiConfigsSyncedAt || '');
    const now = nextTimestamp();

    sqlite.prepare(`
      INSERT INTO sync_state (id, remote_url, user_json, auth_token, last_synced_at, auto_sync, sync_ai_keys, key_backfill_done, ai_configs_synced_at, updated_at)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        remote_url = excluded.remote_url,
        user_json = excluded.user_json,
        auth_token = excluded.auth_token,
        last_synced_at = excluded.last_synced_at,
        auto_sync = excluded.auto_sync,
        sync_ai_keys = excluded.sync_ai_keys,
        key_backfill_done = excluded.key_backfill_done,
        ai_configs_synced_at = excluded.ai_configs_synced_at,
        updated_at = excluded.updated_at
    `).run(remoteUrl, user ? JSON.stringify(user) : null, encryptSecret(authToken), lastSyncedAt, autoSync, syncAiKeys, keyBackfillDone, aiConfigsSyncedAt || null, now);

    return getSyncState({ includeToken: false });
  });

  const clearSyncState = () => {
    sqlite.prepare('DELETE FROM sync_state WHERE id = 1').run();
    return getSyncState({ includeToken: false });
  };

  const exportSyncSnapshot = (ownerId = DEFAULT_OWNER, since = null, { fullAiConfigs = false, aiConfigsSince = null } = {}) => {
    const owner = ownerId || DEFAULT_OWNER;
    const hasSince = Boolean(since && String(since).trim());
    const sinceVal = hasSince ? String(since).trim() : null;

    const readingRows = hasSince
      ? sqlite.prepare(`
        SELECT r.*, sp.version AS strategy_version
        FROM readings r
        LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
        WHERE r.owner_id = ? AND COALESCE(r.updated_at, r.created_at) > ?
        ORDER BY COALESCE(r.updated_at, r.created_at) ASC
      `).all(owner, sinceVal)
      : sqlite.prepare(`
        SELECT r.*, sp.version AS strategy_version
        FROM readings r
        LEFT JOIN strategy_profiles sp ON sp.id = r.strategy_version_id
        WHERE r.owner_id = ?
        ORDER BY COALESCE(r.updated_at, r.created_at) ASC
      `).all(owner);

    const readings = readingRows.map((r) => ({
      chartId: r.chart_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at || r.created_at,
      deletedAt: r.deleted_at ?? null,
      mode: r.mode,
      method: r.method,
      question: r.question,
      categoryId: r.category_id,
      categoryName: r.category_name,
      benName: r.ben_name,
      bianName: r.bian_name,
      chart: JSON.parse(r.chart_json),
      ruleSummary: r.rule_summary,
      strategyVersion: r.strategy_version === null || r.strategy_version === undefined ? null : Number(r.strategy_version)
    }));

    for (const row of sqlite.prepare('SELECT chart_id, cleared_at FROM cleared_readings WHERE owner_id = ? AND cleared_at > ?').iterate(owner, sinceVal || '')) {
      readings.push({ chartId: row.chart_id, updatedAt: row.cleared_at, deletedAt: row.cleared_at, cleared: true });
    }

    const verificationRows = hasSince
      ? sqlite.prepare('SELECT * FROM verifications WHERE owner_id = ? AND COALESCE(updated_at, created_at) > ? ORDER BY updated_at ASC').all(owner, sinceVal)
      : sqlite.prepare('SELECT * FROM verifications WHERE owner_id = ? ORDER BY updated_at ASC').all(owner);
    const verifications = verificationRows.map(formatVerificationRow);

    const interpRows = hasSince
      ? sqlite.prepare(`
        SELECT ai.*, sp.version AS strategy_version
        FROM ai_interpretations ai
        JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
        LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
        WHERE ai.owner_id = ? AND r.deleted_at IS NULL AND ai.created_at > ?
        ORDER BY ai.id ASC
      `).all(owner, sinceVal)
      : sqlite.prepare(`
        SELECT ai.*, sp.version AS strategy_version
        FROM ai_interpretations ai
        JOIN readings r ON r.chart_id = ai.chart_id AND r.owner_id = ai.owner_id
        LEFT JOIN strategy_profiles sp ON sp.id = ai.strategy_version_id
        WHERE ai.owner_id = ? AND r.deleted_at IS NULL
        ORDER BY ai.id ASC
      `).all(owner);
    const interpretations = interpRows.map((row) => ({
      clientUid: row.client_uid || `${row.chart_id}:${row.role}:${row.created_at}`,
      chartId: row.chart_id,
      role: row.role,
      content: row.content,
      providerName: row.provider_name,
      model: row.model,
      strategyVersion: row.strategy_version === null || row.strategy_version === undefined ? null : Number(row.strategy_version),
      promptSnapshot: row.prompt_snapshot ?? null,
      usage: row.usage_json ? JSON.parse(row.usage_json) : null,
      createdAt: row.created_at
    }));

    const strategyRows = hasSince
      ? sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND COALESCE(updated_at, created_at) > ? ORDER BY version ASC').all(owner, sinceVal)
      : sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? ORDER BY version ASC').all(owner);
    const strategies = strategyRows.map(formatStrategyRow);

    // 首次/升级后的补全阶段全量导出；之后按客户端已上传游标增量导出，减少 Key 反复过网
    const configCutoff = fullAiConfigs
      ? null
      : (aiConfigsSince !== null && aiConfigsSince !== undefined
        ? String(aiConfigsSince).trim()
        : (hasSince ? sinceVal : null));
    const configRows = configCutoff
      ? sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND COALESCE(updated_at, created_at) > ? ORDER BY id ASC').all(owner, configCutoff)
      : sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? ORDER BY id ASC').all(owner);
    const aiConfigs = configRows.map((row) => {
      const base = {
        name: row.name,
        provider: row.provider,
        baseUrl: row.base_url,
        model: row.model,
        contextWindow: Number(row.context_window || 1048576),
        reasoningEffort: VALID_REASONING_EFFORTS.has(row.reasoning_effort) ? row.reasoning_effort : 'auto',
        isActive: Boolean(row.is_active),
        hasApiKey: Boolean(row.api_key),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        deletedAt: row.deleted_at ?? null
      };
      // 同步要带上 Key；墓碑和解不开的密文不导出，避免泄露或用空值覆盖对端已有密钥
      if (row.deleted_at || !row.api_key) {
        base.apiKey = '';
      } else {
        try {
          base.apiKey = formatAiConfigRow(row, true, masterKey)?.apiKey || '';
        } catch {
          delete base.apiKey;
        }
      }
      return base;
    });

    return { readings, verifications, interpretations, strategies, aiConfigs };
  };

  const applySyncRecords = (ownerId = DEFAULT_OWNER, incoming = {}, { acceptClearReceipts = false, forceKeys = null } = {}) => runInTransaction(() => {
    const owner = ownerId || DEFAULT_OWNER;
    ensureOwnerBaselineStrategy(owner);
    const now = nextTimestamp();
    const forced = (entity, key) => Array.isArray(forceKeys?.[entity]) && forceKeys[entity].map(String).includes(String(key));

    const acceptedKeys = {
      readings: new Set(),
      verifications: new Set(),
      interpretations: new Set(),
      strategies: new Set(),
      aiConfigs: new Set()
    };
    const unchangedKeys = {
      readings: new Set(),
      verifications: new Set(),
      interpretations: new Set(),
      strategies: new Set(),
      aiConfigs: new Set()
    };
    const serverWins = {
      readings: new Set(),
      verifications: new Set(),
      strategies: new Set(),
      aiConfigs: new Set()
    };
    let acceptedCount = 0;

    // 1. 合并策略版本历史（不破坏对方当前激活策略）
    const deployed = getStrategyDeployment(owner);
    const versionToId = new Map();
    const refreshVersionMap = () => {
      versionToId.clear();
      for (const r of sqlite.prepare('SELECT id, version FROM strategy_profiles WHERE owner_id = ?').all(owner)) {
        versionToId.set(Number(r.version), Number(r.id));
      }
    };
    refreshVersionMap();

    for (const s of Array.isArray(incoming.strategies) ? incoming.strategies : []) {
      const version = Number(s?.version);
      if (!Number.isInteger(version) || version < 1 || !s.config || typeof s.config !== 'object') continue;
      const incomingUpdated = s.updatedAt || s.createdAt || now;
      const cfgJson = JSON.stringify(s.config);
      const existing = sqlite.prepare('SELECT * FROM strategy_profiles WHERE owner_id = ? AND version = ?').get(owner, version);

      if (!existing) {
        sqlite.prepare(`
          INSERT INTO strategy_profiles (
            owner_id, version, name, is_active, parent_version_id, config_json,
            change_summary, rationale, evidence_chart_ids_json, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          owner,
          version,
          String(s.name || `策略 v${version}`),
          cfgJson,
          String(s.changeSummary || ''),
          String(s.rationale || ''),
          JSON.stringify(Array.isArray(s.evidenceChartIds) ? s.evidenceChartIds : []),
          String(s.createdBy || 'sync'),
          s.createdAt || incomingUpdated,
          incomingUpdated
        );
        acceptedKeys.strategies.add(version);
        acceptedCount++;
      } else if (existing.config_json === cfgJson && existing.name === String(s.name || existing.name)) {
        unchangedKeys.strategies.add(version);
      } else {
        const cmp = compareIsoTime(incomingUpdated, existing.updated_at || existing.created_at);
        if (cmp > 0 && deployed?.strategy.id !== existing.id) {
          sqlite.prepare(`
            UPDATE strategy_profiles
            SET name = ?, config_json = ?, change_summary = ?, rationale = ?,
                evidence_chart_ids_json = ?, updated_at = ?
            WHERE id = ? AND owner_id = ?
          `).run(
            String(s.name || existing.name),
            cfgJson,
            String(s.changeSummary ?? existing.change_summary),
            String(s.rationale ?? existing.rationale),
            JSON.stringify(Array.isArray(s.evidenceChartIds) ? s.evidenceChartIds : JSON.parse(existing.evidence_chart_ids_json || '[]')),
            incomingUpdated,
            existing.id,
            owner
          );
          acceptedKeys.strategies.add(version);
          acceptedCount++;
        } else {
          serverWins.strategies.add(version);
        }
      }
    }
    refreshVersionMap();
    const fallbackStrategyId = versionToId.get(1) ?? getActiveStrategy(owner)?.id ?? null;

    const wasCleared = sqlite.prepare('SELECT cleared_at FROM cleared_readings WHERE owner_id = ? AND chart_id = ?');
    // 2. 合并卦录（基于 updated_at 的 Last-Write-Wins，含软删除墓碑传播）
    for (const item of Array.isArray(incoming.readings) ? incoming.readings : []) {
      const chartId = String(item?.chartId || item?.chart?.chartId || '').trim();
      if (!chartId) continue;
      if (acceptClearReceipts && item.cleared === true && item.deletedAt) {
        sqlite.prepare('DELETE FROM readings WHERE owner_id = ? AND chart_id = ?').run(owner, chartId);
        continue;
      }
      const tombstone = wasCleared.get(owner, chartId);
      if (tombstone) {
        if (item.deletedAt === tombstone.cleared_at) unchangedKeys.readings.add(chartId);
        else serverWins.readings.add(chartId);
        continue;
      }
      const incomingUpdated = forced('readings', chartId) ? now : (item.updatedAt || item.deletedAt || item.createdAt || now);
      const incomingDeleted = item.deletedAt || null;
      const existing = sqlite.prepare('SELECT * FROM readings WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);

      const chartObj = item.chart && typeof item.chart === 'object' ? item.chart : null;
      const mode = item.mode || chartObj?.mode || existing?.mode || 'liuyao';
      const method = item.method || chartObj?.method || chartObj?.casting?.method || existing?.method || '';
      const question = String(item.question ?? chartObj?.question ?? existing?.question ?? '').trim();
      const categoryId = item.categoryId || chartObj?.category?.id || existing?.category_id || 'general';
      const categoryName = item.categoryName || chartObj?.category?.name || existing?.category_name || '综合占问';
      const benName = item.benName || chartObj?.hexagrams?.ben?.fullName || chartObj?.hexagrams?.ben?.name || existing?.ben_name || '';
      const bianName = item.bianName || chartObj?.hexagrams?.bian?.fullName || chartObj?.hexagrams?.bian?.name || existing?.bian_name || '';
      const ruleSummary = item.ruleSummary || chartObj?.[mode]?.diagnosis?.summary || existing?.rule_summary || '';
      const chartJson = chartObj ? JSON.stringify(chartObj) : (existing?.chart_json || JSON.stringify({ chartId, mode, question }));
      const mappedSid = (item.strategyVersion && versionToId.get(Number(item.strategyVersion)))
        || existing?.strategy_version_id
        || fallbackStrategyId;

      if (!existing) {
        sqlite.prepare(`
          INSERT INTO readings (
            chart_id, owner_id, created_at, updated_at, deleted_at, mode, method, question,
            category_id, category_name, ben_name, bian_name, chart_json, rule_summary, strategy_version_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          chartId,
          owner,
          item.createdAt || incomingUpdated,
          incomingUpdated,
          incomingDeleted,
          mode,
          method,
          question,
          categoryId,
          categoryName,
          benName,
          bianName,
          chartJson,
          ruleSummary,
          mappedSid
        );
        acceptedKeys.readings.add(chartId);
        acceptedCount++;
      } else {
        const cmp = compareIsoTime(incomingUpdated, existing.updated_at || existing.created_at);
        const tombstoneTieBreak = cmp === 0 && Boolean(incomingDeleted) && !existing.deleted_at;
        if (cmp > 0 || tombstoneTieBreak) {
          sqlite.prepare(`
            UPDATE readings
            SET updated_at = ?, deleted_at = ?, mode = ?, method = ?, question = ?,
                category_id = ?, category_name = ?, ben_name = ?, bian_name = ?,
                chart_json = ?, rule_summary = ?, strategy_version_id = ?
            WHERE chart_id = ? AND owner_id = ?
          `).run(
            incomingUpdated,
            incomingDeleted,
            mode,
            method,
            question,
            categoryId,
            categoryName,
            benName,
            bianName,
            chartJson,
            ruleSummary,
            mappedSid,
            chartId,
            owner
          );
          if (incomingDeleted) {
            sqlite.prepare('UPDATE verifications SET deleted_at = ?, updated_at = ? WHERE chart_id = ? AND owner_id = ?')
              .run(incomingDeleted, incomingUpdated, chartId, owner);
            sqlite.prepare('DELETE FROM ai_interpretations WHERE chart_id = ? AND owner_id = ?').run(chartId, owner);
          }
          acceptedKeys.readings.add(chartId);
          acceptedCount++;
        } else if (cmp === 0 && Boolean(incomingDeleted) === Boolean(existing.deleted_at)) {
          unchangedKeys.readings.add(chartId);
        } else {
          serverWins.readings.add(chartId);
        }
      }
    }

    // 3. 合并验卦记录（基于 updated_at 的 Last-Write-Wins）
    for (const v of Array.isArray(incoming.verifications) ? incoming.verifications : []) {
      const chartId = String(v?.chartId || '').trim();
      if (!chartId) continue;
      const parentReading = sqlite.prepare('SELECT chart_id FROM readings WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);
      if (!parentReading) continue;

      const incomingUpdated = forced('verifications', chartId) ? now : (v.updatedAt || v.deletedAt || v.createdAt || now);
      const incomingDeleted = v.deletedAt || null;
      const existing = sqlite.prepare('SELECT * FROM verifications WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);

      const normalizedOutcome = VALID_OUTCOMES.has(v.outcome) ? v.outcome : (LEGACY_STATUS_MAP[v.outcome] || 'pending');
      const normalizedTiming = VALID_TIMING.has(v.timingMatch) ? v.timingMatch : 'na';
      const score = v.accuracyScore === null || v.accuracyScore === undefined || v.accuracyScore === ''
        ? null
        : Math.min(5, Math.max(1, Math.round(Number(v.accuracyScore))));
      const tagsJson = JSON.stringify(Array.isArray(v.feedbackTags) ? [...new Set(v.feedbackTags.map((t) => String(t || '').trim()).filter(Boolean))] : []);

      if (!existing) {
        sqlite.prepare(`
          INSERT INTO verifications (
            chart_id, owner_id, outcome, accuracy_score, timing_match,
            actual_event, feedback_tags_json, user_notes, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          chartId,
          owner,
          normalizedOutcome,
          Number.isFinite(score) ? score : null,
          normalizedTiming,
          String(v.actualEvent || '').trim(),
          tagsJson,
          String(v.userNotes || '').trim(),
          v.createdAt || incomingUpdated,
          incomingUpdated,
          incomingDeleted
        );
        acceptedKeys.verifications.add(chartId);
        acceptedCount++;
      } else {
        const cmp = compareIsoTime(incomingUpdated, existing.updated_at || existing.created_at);
        if (cmp > 0) {
          sqlite.prepare(`
            UPDATE verifications
            SET outcome = ?, accuracy_score = ?, timing_match = ?, actual_event = ?,
                feedback_tags_json = ?, user_notes = ?, updated_at = ?, deleted_at = ?
            WHERE chart_id = ? AND owner_id = ?
          `).run(
            normalizedOutcome,
            Number.isFinite(score) ? score : null,
            normalizedTiming,
            String(v.actualEvent || '').trim(),
            tagsJson,
            String(v.userNotes || '').trim(),
            incomingUpdated,
            incomingDeleted,
            chartId,
            owner
          );
          acceptedKeys.verifications.add(chartId);
          acceptedCount++;
        } else if (cmp === 0) {
          unchangedKeys.verifications.add(chartId);
        } else {
          serverWins.verifications.add(chartId);
        }
      }
    }

    // 4. 合并 AI 对话记录（按 client_uid 或 (chart_id, role, created_at) 幂等去重）
    for (const item of Array.isArray(incoming.interpretations) ? incoming.interpretations : []) {
      const chartId = String(item?.chartId || '').trim();
      const role = String(item?.role || '').trim();
      if (!chartId || !role || item.content === undefined) continue;
      const parentReading = sqlite.prepare('SELECT chart_id, deleted_at FROM readings WHERE chart_id = ? AND owner_id = ?').get(chartId, owner);
      if (!parentReading || parentReading.deleted_at) continue;

      const createdAt = item.createdAt || now;
      const clientUid = item.clientUid || `${chartId}:${role}:${createdAt}`;
      const dup = sqlite.prepare(`
        SELECT id FROM ai_interpretations
        WHERE owner_id = ? AND (client_uid = ? OR (chart_id = ? AND role = ? AND created_at = ?))
        LIMIT 1
      `).get(owner, clientUid, chartId, role, createdAt);

      if (dup) {
        unchangedKeys.interpretations.add(clientUid);
        continue;
      }

      const mappedSid = (item.strategyVersion && versionToId.get(Number(item.strategyVersion))) || null;
      sqlite.prepare(`
        INSERT INTO ai_interpretations (
          owner_id, client_uid, chart_id, role, content, provider_name, model,
          strategy_version_id, prompt_snapshot, usage_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        owner,
        clientUid,
        chartId,
        role,
        String(item.content),
        String(item.providerName || ''),
        String(item.model || ''),
        mappedSid,
        item.promptSnapshot ?? null,
        item.usage ? JSON.stringify(item.usage) : null,
        createdAt
      );
      acceptedKeys.interpretations.add(clientUid);
      acceptedCount++;
    }

    // 5. 合并 AI 服务配置（携带 API Key 时加密落库；空值或掩码保留已有密钥；全局配置不参与同步）
    let activeConfigCount = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1').get(owner).cnt);

    for (const cfg of Array.isArray(incoming.aiConfigs) ? incoming.aiConfigs : []) {
      if (cfg?.isGlobal === true || cfg?.isManaged === true || cfg?.remoteManaged === true) continue;
      const name = String(cfg?.name || '').trim();
      const provider = String(cfg?.provider || '').trim();
      if (!name || !provider) continue;
      const incomingUpdated = forced('aiConfigs', name) ? now : (cfg.updatedAt || cfg.deletedAt || cfg.createdAt || now);
      const incomingDeleted = cfg.deletedAt || null;
      const existing = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(owner, name);

      // 带 Key 同步：非空且非掩码时加密写入；空值或掩码保留已有密钥
      const incomingKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
      const keyIsMasked = incomingKey.includes('****') || /^\*+$/.test(incomingKey);
      const keyIsCiphertext = incomingKey.startsWith('enc:v1:');
      const incomingHasKey = Boolean(incomingKey && !keyIsMasked && !keyIsCiphertext);
      const finalApiKey = incomingHasKey
        ? encryptSecret(incomingKey)
        : (existing ? existing.api_key : '');

      const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;
      const contextWindow = Number.isFinite(Number(cfg.contextWindow)) && Number(cfg.contextWindow) > 0
        ? Math.min(10485760, Math.max(4096, Math.round(Number(cfg.contextWindow))))
        : (existing?.context_window || preset.defaultContextWindow || 1048576);
      const reasoningEffort = VALID_REASONING_EFFORTS.has(cfg.reasoningEffort)
        ? cfg.reasoningEffort
        : (existing?.reasoning_effort || preset.defaultReasoningEffort || 'auto');

      if (!existing) {
        const shouldActivate = !incomingDeleted && activeConfigCount === 0 && Boolean(cfg.isActive) ? 1 : 0;
        if (shouldActivate) activeConfigCount = 1;
        sqlite.prepare(`
          INSERT INTO ai_configs (
            owner_id, name, provider, base_url, api_key, model,
            temperature, max_tokens, context_window, max_output_tokens,
            reasoning_effort, is_active, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?)
        `).run(
          owner,
          name,
          provider,
          String(cfg.baseUrl || ''),
          finalApiKey,
          String(cfg.model || ''),
          legacyTempNotNull ? 0.4 : null,
          contextWindow,
          reasoningEffort,
          shouldActivate,
          cfg.createdAt || incomingUpdated,
          incomingUpdated,
          incomingDeleted
        );
        acceptedKeys.aiConfigs.add(name);
        acceptedCount++;
      } else {
        const cmp = compareIsoTime(incomingUpdated, existing.updated_at || existing.created_at);
        const tombstoneTieBreak = cmp === 0 && Boolean(incomingDeleted) && !existing.deleted_at;
        if (cmp > 0 || tombstoneTieBreak) {
          sqlite.prepare(`
            UPDATE ai_configs
            SET provider = ?, base_url = ?, api_key = ?, model = ?,
                context_window = ?,
                reasoning_effort = ?, is_active = ?, updated_at = ?, deleted_at = ?
            WHERE id = ? AND owner_id = ?
          `).run(
            provider,
            String(cfg.baseUrl ?? existing.base_url),
            finalApiKey,
            String(cfg.model ?? existing.model),
            contextWindow,
            reasoningEffort,
            incomingDeleted ? 0 : existing.is_active,
            incomingUpdated,
            incomingDeleted,
            existing.id,
            owner
          );
          acceptedCount++;
          // 没带 Key 但服务端有：保留服务端密钥，并让这条配置随 changes 回传
          if (incomingHasKey || !existing.api_key) acceptedKeys.aiConfigs.add(name);
        } else if (cmp === 0 && Boolean(incomingDeleted) === Boolean(existing.deleted_at)) {
          if (incomingDeleted || !incomingHasKey) {
            if (!existing.api_key || incomingHasKey) unchangedKeys.aiConfigs.add(name);
            // 服务端有 Key、请求没带：保持未标记，让快照把 Key 回传
          } else {
            let existingPlain = '';
            try {
              existingPlain = formatAiConfigRow(existing, true, masterKey)?.apiKey || '';
            } catch {
              existingPlain = '';
            }
            if (existingPlain === incomingKey) {
              unchangedKeys.aiConfigs.add(name);
            } else if (!existingPlain || incomingKey > existingPlain) {
              // 时间戳相同且两端 Key 不同：按字典序收敛，避免两台设备来回覆盖
              sqlite.prepare('UPDATE ai_configs SET api_key = ? WHERE id = ? AND owner_id = ?').run(finalApiKey, existing.id, owner);
              acceptedKeys.aiConfigs.add(name);
              acceptedCount++;
            }
            // 服务端明文更大时保持未标记，让快照把服务端 Key 回传
          }
        } else {
          serverWins.aiConfigs.add(name);
        }
      }
    }

    return { acceptedCount, acceptedKeys, unchangedKeys, serverWins };
  });

  /**
   * 将本地冲突记录的 updated_at 推到当前时间，让后续 LWW 合并保留本机版本。
   *
   * @param {{readings?: string[], verifications?: string[], aiConfigs?: string[]}} keys 冲突主键
   * @param {string} [timestamp] 目标时间戳
   * @returns {number} 更新的记录数
   */
  const touchSyncRecords = (keys = {}, timestamp = nextTimestamp()) => runInTransaction(() => {
    const ts = timestamp || nextTimestamp();
    let updated = 0;
    const touch = (table, keyColumn, list) => {
      const stmt = sqlite.prepare(`UPDATE ${table} SET updated_at = ? WHERE owner_id = ? AND ${keyColumn} = ?`);
      for (const key of Array.isArray(list) ? list : []) {
        const result = stmt.run(ts, DEFAULT_OWNER, String(key));
        updated += Number(result.changes || 0);
      }
    };
    touch('readings', 'chart_id', keys.readings);
    touch('verifications', 'chart_id', keys.verifications);
    touch('ai_configs', 'name', keys.aiConfigs);
    return updated;
  });

  return {
    getSyncState,
    checkDesktopSyncDestination,
    setSyncState,
    clearSyncState,
    exportSyncSnapshot,
    applySyncRecords,
    touchSyncRecords
  };
}
