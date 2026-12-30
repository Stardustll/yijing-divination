/**
 * Personal & admin-managed AI configuration, policy, Beijing UTC+8 daily quota, and usage telemetry repository.
 * Enforces strict privacy boundary: admins NEVER read/decrypt private user API keys, and users NEVER read managed secrets or baseUrls.
 */
import { normalizeAiRuntimeConfig, PROVIDER_PRESETS, sanitizeSecretText, type AiRuntimeConfig } from '@yijing/ai';
import { DEFAULT_MAX_CONCURRENT_PER_USER } from '@yijing/contracts';
import type {
  AdminManagedAiConfigRecord,
  AdminManagedAiStats,
  AdminManagedAiUsageQuery,
  AiConfigRecord,
  AiConfigUpsertRequest,
  AiPolicy,
  AiStatus,
  AiUsageLogRecord,
  ManagedAiQuota,
  UserRole
} from '@yijing/contracts';
import { HttpStatusError } from '../../security/ssrf.js';
import { DEFAULT_OWNER, GLOBAL_AI_OWNER, type DatabaseClient } from '../client.js';
import { formatAiConfigRow, getBeijingDayStartIso, getDefaultAiPolicy, isLegacyLocalRuleRow } from './formatters.js';

export interface AiRepo {
  getAiPolicy(): AiPolicy;
  updateAiPolicy(patch: Partial<AiPolicy>, updatedBy?: string | null): AiPolicy;
  isForceManaged(ownerId: string, role?: UserRole | null): boolean;
  listUserAiConfigs(ownerId: string, role?: UserRole | null): AiConfigRecord[];
  getUserAiConfigById(ownerId: string, id: number, role?: UserRole | null, includeSecret?: boolean): (AiConfigRecord & { apiKey: string }) | null;
  upsertPersonalAiConfig(ownerId: string, input: AiConfigUpsertRequest): AiConfigRecord;
  activateUserAiConfig(ownerId: string, id: number, role?: UserRole | null): AiConfigRecord;
  deletePersonalAiConfig(ownerId: string, id: number): { deleted: boolean; id: number };
  resolveActiveRuntimeConfig(ownerId: string, role?: UserRole | null, overrideId?: number | null): AiRuntimeConfig | null;
  buildAiStatus(ownerId: string, role?: UserRole | null): AiStatus;
  getManagedAiQuotaStatus(ownerId: string, role?: UserRole | null): ManagedAiQuota;
  recordAiUsageLog(entry: {
    userId: string;
    configId?: number | null;
    configName?: string;
    isManaged: boolean;
    action: AiUsageLogRecord['action'];
    provider: string;
    model: string;
    status: AiUsageLogRecord['status'];
    latencyMs: number;
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
    errorMessage?: string;
  }): AiUsageLogRecord;
  listUserAiUsageLogs(ownerId: string, limit?: number): AiUsageLogRecord[];
  // Admin managed AI pool ONLY (never touches private user configs!)
  listGlobalAiConfigs(): AdminManagedAiConfigRecord[];
  getGlobalAiConfigById(id: number, includeSecret?: boolean): (AiConfigRecord & { apiKey: string }) | null;
  upsertGlobalAiConfig(input: AiConfigUpsertRequest): AdminManagedAiConfigRecord;
  activateGlobalAiConfig(id: number): AdminManagedAiConfigRecord;
  deleteGlobalAiConfig(id: number): { deleted: boolean; id: number };
  recordGlobalAiTestResult(id: number, res: { ok: boolean; latencyMs: number; error?: string }): AdminManagedAiConfigRecord;
  listAdminAiUsageLogs(query?: Partial<AdminManagedAiUsageQuery>): { items: AiUsageLogRecord[]; total: number; limit: number; offset: number };
  getManagedAiStats(): AdminManagedAiStats;
  computeUserAiAccess(userId: string, role: UserRole): { aiAccessMode: 'personal' | 'managed_targeted' | 'managed_global' | 'none'; aiEffectiveLabel: string };
  computeUsersAiAccessBatch(users: ReadonlyArray<{ id: string; role: UserRole }>): Map<string, { aiAccessMode: 'personal' | 'managed_targeted' | 'managed_global' | 'none'; aiEffectiveLabel: string }>;
}

/**
 * Create the personal & managed AI configuration and usage repository.
 *
 * @param client Shared SQLite + Drizzle client.
 * @returns AiRepo instance.
 */
export function createAiRepo(client: DatabaseClient): AiRepo {
  const { sqlite, runInTransaction, nextTimestamp, nextSyncSeq, encrypt, masterKey } = client;

  const getAiPolicy = (): AiPolicy => {
    const defaults = getDefaultAiPolicy();
    const row = sqlite.prepare("SELECT value_json FROM system_settings WHERE key = 'ai_policy'").get() as { value_json: string } | undefined;
    if (!row) return defaults;
    const parsed = JSON.parse(row.value_json) as Partial<AiPolicy>;
    const parsedConcurrency = Number(parsed.maxConcurrentPerUser);
    return {
      enabled: parsed.enabled !== undefined ? Boolean(parsed.enabled) : defaults.enabled,
      allowUserCustomAi: parsed.allowUserCustomAi !== undefined ? Boolean(parsed.allowUserCustomAi) : defaults.allowUserCustomAi,
      dailyLimitPerUser: Number.isInteger(Number(parsed.dailyLimitPerUser)) ? Math.max(0, Math.min(10000, Number(parsed.dailyLimitPerUser))) : defaults.dailyLimitPerUser,
      maxConcurrentPerUser: Number.isInteger(parsedConcurrency) && parsedConcurrency > 0
        ? Math.max(1, Math.min(100, parsedConcurrency))
        : (defaults.maxConcurrentPerUser ?? DEFAULT_MAX_CONCURRENT_PER_USER)
    };
  };

  const updateAiPolicy = (patch: Partial<AiPolicy>, updatedBy: string | null = null): AiPolicy =>
    runInTransaction(() => {
      const cur = getAiPolicy();
      const next: AiPolicy = {
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
        allowUserCustomAi: patch.allowUserCustomAi !== undefined ? Boolean(patch.allowUserCustomAi) : cur.allowUserCustomAi,
        dailyLimitPerUser: patch.dailyLimitPerUser !== undefined ? patch.dailyLimitPerUser : cur.dailyLimitPerUser,
        maxConcurrentPerUser: patch.maxConcurrentPerUser !== undefined
          ? Math.max(1, Math.min(100, Number(patch.maxConcurrentPerUser)))
          : cur.maxConcurrentPerUser
      };
      const now = nextTimestamp();
      sqlite.prepare(`
        INSERT INTO system_settings (key, value_json, updated_by, updated_at)
        VALUES ('ai_policy', ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `).run(JSON.stringify(next), updatedBy, now);
      return next;
    });

  const isForceManaged = (_ownerId: string, role?: UserRole | null): boolean => {
    if (role === 'admin') return false;
    const policy = getAiPolicy();
    return policy.enabled && !policy.allowUserCustomAi;
  };

  const isRowEligibleForUser = (row: Record<string, unknown>, ownerId: string, role?: UserRole | null): boolean => {
    if (!Boolean(row.enabled) || row.deleted_at) return false;
    const scope = String(row.distribution_scope || 'all_users');
    if (scope === 'admins_only') return role === 'admin';
    if (scope === 'selected_users') {
      const targets: string[] = row.target_user_ids_json ? JSON.parse(String(row.target_user_ids_json)) : [];
      return targets.includes(ownerId);
    }
    return true;
  };

  const listEligibleGlobalRows = (ownerId: string, role?: UserRole | null): Array<Record<string, unknown>> => {
    const policy = getAiPolicy();
    if (!policy.enabled) return [];
    const rows = sqlite.prepare(`
      SELECT * FROM ai_configs
      WHERE owner_id = ? AND deleted_at IS NULL AND enabled = 1
      ORDER BY is_active DESC, id ASC
    `).all(GLOBAL_AI_OWNER) as Array<Record<string, unknown>>;
    return rows.filter((r) => !isLegacyLocalRuleRow(r) && isRowEligibleForUser(r, ownerId, role));
  };

  const getPreferredManagedId = (ownerId: string): number | null => {
    const row = sqlite.prepare('SELECT preferred_managed_config_id FROM user_ai_preferences WHERE owner_id = ?').get(ownerId) as
      | { preferred_managed_config_id: number | null }
      | undefined;
    return row?.preferred_managed_config_id ? Number(row.preferred_managed_config_id) : null;
  };

  const formatManagedForUser = (row: Record<string, unknown>, isSelectedActive: boolean): AiConfigRecord => {
    const base = formatAiConfigRow(row, false, masterKey)!;
    const scopeLabel = base.distributionScope === 'selected_users'
      ? '定向托管'
      : (base.distributionScope === 'admins_only' ? '仅管理员' : '全员托管');
    // Strict security boundary: hide managed upstream baseUrl & apiKey from non-admin read views.
    return {
      ...base,
      baseUrl: '',
      apiKey: '',
      targetUserIds: [],
      isActive: isSelectedActive,
      isGlobal: true,
      isManaged: true,
      isDefaultManaged: Boolean(row.is_active),
      readOnly: true,
      managedScopeLabel: scopeLabel
    };
  };

  const listUserAiConfigs: AiRepo['listUserAiConfigs'] = (ownerId, role) => {
    const owner = ownerId || DEFAULT_OWNER;
    const forceManaged = isForceManaged(owner, role);
    const personalRows = sqlite.prepare(`
      SELECT * FROM ai_configs
      WHERE owner_id = ? AND deleted_at IS NULL
      ORDER BY is_active DESC, id ASC
    `).all(owner) as Array<Record<string, unknown>>;

    const personalConfigs = personalRows.filter((r) => !isLegacyLocalRuleRow(r)).map((r) => ({
      ...formatAiConfigRow(r, false, masterKey)!,
      isGlobal: false,
      isManaged: false,
      readOnly: false
    }));
    const activePersonal = forceManaged ? null : (personalConfigs.find((c) => c.isActive) ?? null);
    const eligibleGlobal = listEligibleGlobalRows(owner, role);
    const prefId = getPreferredManagedId(owner);

    let activeManagedId: number | null = null;
    if (!activePersonal && eligibleGlobal.length > 0) {
      const preferred = prefId ? eligibleGlobal.find((r) => Number(r.id) === prefId) : undefined;
      const defaultRow = eligibleGlobal.find((r) => Boolean(r.is_active));
      activeManagedId = Number((preferred ?? defaultRow ?? eligibleGlobal[0])!.id);
    }

    const finalPersonal = personalConfigs.map((c) => ({ ...c, isActive: Boolean(activePersonal && c.id === activePersonal.id) }));
    const finalManaged = eligibleGlobal.map((r) => formatManagedForUser(r, activeManagedId === Number(r.id)));
    return [...finalPersonal, ...finalManaged];
  };

  const getUserAiConfigById: AiRepo['getUserAiConfigById'] = (ownerId, id, role, includeSecret = false) => {
    const owner = ownerId || DEFAULT_OWNER;
    const ownRow = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(id, owner) as
      | Record<string, unknown>
      | undefined;
    if (ownRow && !isLegacyLocalRuleRow(ownRow)) {
      return { ...formatAiConfigRow(ownRow, includeSecret, masterKey)!, isGlobal: false, isManaged: false, readOnly: false };
    }
    const globalRow = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(id, GLOBAL_AI_OWNER) as
      | Record<string, unknown>
      | undefined;
    if (globalRow && !isLegacyLocalRuleRow(globalRow) && getAiPolicy().enabled && isRowEligibleForUser(globalRow, owner, role)) {
      const formatted = formatAiConfigRow(globalRow, includeSecret, masterKey)!;
      if (!includeSecret) {
        return { ...formatManagedForUser(globalRow, false), apiKey: '' };
      }
      return { ...formatted, isGlobal: true, isManaged: true, readOnly: true };
    }
    return null;
  };

  const upsertPersonalAiConfig: AiRepo['upsertPersonalAiConfig'] = (ownerId, input) =>
    runInTransaction(() => {
      const owner = ownerId || DEFAULT_OWNER;
      const preset = PROVIDER_PRESETS[input.provider] || PROVIDER_PRESETS.custom;
      const existing = (input.id
        ? sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ?').get(input.id, owner)
        : sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(owner, input.name)) as
        | Record<string, unknown>
        | undefined;

      const incomingKey = String(input.apiKey ?? '').trim();
      const isEncryptedKey = incomingKey.startsWith('enc:v1:');
      if (isEncryptedKey) {
        throw new HttpStatusError(400, 'API Key 不能为密文格式，请填写明文密钥');
      }
      const hasPlainIncomingKey = Boolean(incomingKey) && !incomingKey.includes('****') && !/^\*+$/.test(incomingKey);
      const nextBaseUrl = input.baseUrl || preset.baseUrl;
      const sameEndpoint = Boolean(existing)
        && String(existing!.base_url || '') === nextBaseUrl
        && String(existing!.provider || '') === input.provider;
      const finalApiKey = hasPlainIncomingKey
        ? encrypt(incomingKey)
        : (sameEndpoint ? String(existing!.api_key || '') : '');
      const now = nextTimestamp();
      const syncSeq = nextSyncSeq(owner);
      const ctxWin = input.contextWindow ?? Number(existing?.context_window || preset.defaultContextWindow);
      const effort = input.reasoningEffort ?? (String(existing?.reasoning_effort || preset.defaultReasoningEffort) as AiConfigRecord['reasoningEffort']);
      const shouldActivate = input.isActive !== undefined ? input.isActive : !existing;

      if (shouldActivate) {
        sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
      }

      if (existing) {
        sqlite.prepare(`
          UPDATE ai_configs
          SET name = ?, provider = ?, base_url = ?, api_key = ?, model = ?,
              context_window = ?, reasoning_effort = ?, is_active = ?,
              description = ?, updated_at = ?, deleted_at = NULL, sync_seq = ?
          WHERE id = ? AND owner_id = ?
        `).run(
          input.name,
          input.provider,
          nextBaseUrl,
          finalApiKey,
          input.model || preset.defaultModel,
          ctxWin,
          effort,
          shouldActivate ? 1 : (existing.is_active ? 1 : 0),
          input.description ?? String(existing.description || ''),
          now,
          syncSeq,
          Number(existing.id),
          owner
        );
        return formatAiConfigRow(sqlite.prepare('SELECT * FROM ai_configs WHERE id = ?').get(Number(existing.id)) as Record<string, unknown>, false, masterKey)!;
      }

      const res = sqlite.prepare(`
        INSERT INTO ai_configs (
          owner_id, name, provider, base_url, api_key, model, temperature, max_tokens,
          context_window, max_output_tokens, reasoning_effort, is_active, enabled,
          distribution_scope, target_user_ids_json, description, created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, 1, 'all_users', '[]', ?, ?, ?, NULL, ?)
      `).run(
        owner,
        input.name,
        input.provider,
        nextBaseUrl,
        finalApiKey,
        input.model || preset.defaultModel,
        null,
        ctxWin,
        effort,
        shouldActivate ? 1 : 0,
        input.description || '',
        now,
        now,
        syncSeq
      );
      return formatAiConfigRow(sqlite.prepare('SELECT * FROM ai_configs WHERE id = ?').get(Number(res.lastInsertRowid)) as Record<string, unknown>, false, masterKey)!;
    });

  const activateUserAiConfig: AiRepo['activateUserAiConfig'] = (ownerId, id, role) =>
    runInTransaction(() => {
      const owner = ownerId || DEFAULT_OWNER;
      const now = nextTimestamp();
      const ownRow = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(id, owner) as
        | Record<string, unknown>
        | undefined;
      if (ownRow && !isLegacyLocalRuleRow(ownRow)) {
        if (isForceManaged(owner, role)) {
          throw new HttpStatusError(403, '管理员当前已启用统一托管模式，暂不允许切换个人 AI 配置', 'CUSTOM_AI_DISABLED');
        }
        sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
        sqlite.prepare('UPDATE ai_configs SET is_active = 1, updated_at = ?, sync_seq = ? WHERE id = ? AND owner_id = ?')
          .run(now, nextSyncSeq(owner), id, owner);
        return formatAiConfigRow(sqlite.prepare('SELECT * FROM ai_configs WHERE id = ?').get(id) as Record<string, unknown>, false, masterKey)!;
      }

      const globalRow = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(id, GLOBAL_AI_OWNER) as
        | Record<string, unknown>
        | undefined;
      if (globalRow && !isLegacyLocalRuleRow(globalRow) && getAiPolicy().enabled && isRowEligibleForUser(globalRow, owner, role)) {
        sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(owner);
        sqlite.prepare(`
          INSERT INTO user_ai_preferences (owner_id, preferred_managed_config_id, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(owner_id) DO UPDATE SET preferred_managed_config_id = excluded.preferred_managed_config_id, updated_at = excluded.updated_at
        `).run(owner, id, now);
        return formatManagedForUser(globalRow, true);
      }

      throw new HttpStatusError(403, '无权访问该托管 AI 配置或配置不存在');
    });

  const deletePersonalAiConfig: AiRepo['deletePersonalAiConfig'] = (ownerId, id) => {
    const owner = ownerId || DEFAULT_OWNER;
    const isGlobal = sqlite.prepare('SELECT 1 FROM ai_configs WHERE id = ? AND owner_id = ?').get(id, GLOBAL_AI_OWNER);
    if (isGlobal) throw new HttpStatusError(403, '无权删除管理员统一托管的 AI 配置');
    const exists = sqlite.prepare('SELECT 1 FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(id, owner);
    if (!exists) return { deleted: false, id };
    const now = nextTimestamp();
    const res = sqlite.prepare(`
      UPDATE ai_configs SET deleted_at = ?, is_active = 0, updated_at = ?, sync_seq = ?
      WHERE id = ? AND owner_id = ? AND deleted_at IS NULL
    `).run(now, now, nextSyncSeq(owner), id, owner);
    return { deleted: Number(res.changes) > 0, id };
  };

  const resolveActiveRuntimeConfig: AiRepo['resolveActiveRuntimeConfig'] = (ownerId, role, overrideId) => {
    const owner = ownerId || DEFAULT_OWNER;
    const forceManaged = isForceManaged(owner, role);

    if (overrideId) {
      const found = getUserAiConfigById(owner, overrideId, role, true);
      if (!found) return null;
      if (forceManaged && !found.isManaged) return null;
      return normalizeAiRuntimeConfig({
        ...found,
        source: found.isManaged ? 'managed' : 'personal'
      });
    }

    if (!forceManaged) {
      const ownActive = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL AND is_active = 1 LIMIT 1').get(owner) as
        | Record<string, unknown>
        | undefined;
      if (ownActive && !isLegacyLocalRuleRow(ownActive)) {
        const formatted = formatAiConfigRow(ownActive, true, masterKey)!;
        return normalizeAiRuntimeConfig({ ...formatted, isGlobal: false, isManaged: false, source: 'personal' });
      }
    }

    const eligibleGlobal = listEligibleGlobalRows(owner, role);
    if (eligibleGlobal.length > 0) {
      const prefId = getPreferredManagedId(owner);
      const chosen = (prefId ? eligibleGlobal.find((r) => Number(r.id) === prefId) : undefined)
        ?? eligibleGlobal.find((r) => Boolean(r.is_active))
        ?? eligibleGlobal[0]!;
      const formatted = formatAiConfigRow(chosen, true, masterKey)!;
      return normalizeAiRuntimeConfig({ ...formatted, isGlobal: true, isManaged: true, source: 'managed' });
    }

    if (!forceManaged) {
      const envProvider = process.env.YIJING_AI_PROVIDER?.trim();
      const envBaseUrl = process.env.YIJING_AI_BASE_URL?.trim();
      const envApiKey = process.env.YIJING_AI_API_KEY?.trim();
      const envModel = process.env.YIJING_AI_MODEL?.trim();
      if (envProvider || envBaseUrl || envApiKey || envModel) {
        return normalizeAiRuntimeConfig({
          name: `环境变量 (${envProvider || 'openai'})`,
          provider: envProvider || (envBaseUrl ? 'custom' : 'openai'),
          baseUrl: envBaseUrl,
          apiKey: envApiKey,
          model: envModel,
          contextWindow: process.env.YIJING_AI_CONTEXT_WINDOW,
          reasoningEffort: process.env.YIJING_AI_REASONING_EFFORT,
          isActive: true,
          isManaged: true,
          source: 'env'
        });
      }
    }
    return null;
  };

  const getManagedAiQuotaStatus: AiRepo['getManagedAiQuotaStatus'] = (ownerId, role) => {
    const policy = getAiPolicy();
    const dayStart = getBeijingDayStartIso();
    const row = sqlite.prepare(`
      SELECT COUNT(*) AS cnt FROM ai_usage_logs
      WHERE user_id = ? AND is_managed = 1 AND created_at >= ?
    `).get(ownerId, dayStart) as { cnt: number };
    const usedToday = Number(row.cnt || 0);
    const dailyLimit = role === 'admin' ? 0 : policy.dailyLimitPerUser;
    return {
      dailyLimit,
      usedToday,
      remaining: dailyLimit > 0 ? Math.max(0, dailyLimit - usedToday) : null
    };
  };

  const buildAiStatus: AiRepo['buildAiStatus'] = (ownerId, role) => {
    const policy = getAiPolicy();
    const managedQuota = getManagedAiQuotaStatus(ownerId, role);
    const active = resolveActiveRuntimeConfig(ownerId, role);
    if (!active) {
      return {
        configured: false,
        provider: null,
        model: '',
        name: '',
        id: null,
        contextWindow: 1048576,
        reasoningEffort: 'auto',
        source: 'none',
        isManaged: false,
        allowUserCustomAi: policy.allowUserCustomAi,
        managedQuota
      };
    }
    const preset = PROVIDER_PRESETS[active.provider] || PROVIDER_PRESETS.custom;
    return {
      configured: !preset.requiresApiKey || Boolean(active.apiKey),
      provider: active.provider,
      model: active.model,
      name: active.name,
      id: active.id,
      contextWindow: active.contextWindow,
      reasoningEffort: active.reasoningEffort,
      source: active.source,
      isManaged: active.isManaged,
      allowUserCustomAi: policy.allowUserCustomAi,
      managedQuota
    };
  };

  const formatUsageRow = (row: Record<string, unknown>): AiUsageLogRecord => ({
    id: Number(row.id),
    userId: String(row.user_id),
    configId: row.config_id === null ? null : Number(row.config_id),
    configName: String(row.config_name || ''),
    isManaged: Boolean(row.is_managed),
    action: String(row.action || 'interpret') as AiUsageLogRecord['action'],
    provider: String(row.provider || ''),
    model: String(row.model || ''),
    status: row.status === 'error' ? 'error' : (row.status === 'aborted' ? 'aborted' : 'ok'),
    latencyMs: Number(row.latency_ms || 0),
    promptTokens: row.prompt_tokens === null ? null : Number(row.prompt_tokens),
    completionTokens: row.completion_tokens === null ? null : Number(row.completion_tokens),
    totalTokens: row.total_tokens === null ? null : Number(row.total_tokens),
    errorMessage: String(row.error_message || ''),
    createdAt: String(row.created_at)
  });

  const recordAiUsageLog: AiRepo['recordAiUsageLog'] = (entry) => {
    const now = nextTimestamp();
    const res = sqlite.prepare(`
      INSERT INTO ai_usage_logs (
        user_id, config_id, config_name, is_managed, action, provider, model,
        status, latency_ms, prompt_tokens, completion_tokens, total_tokens, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.userId,
      entry.configId ?? null,
      entry.configName || '',
      entry.isManaged ? 1 : 0,
      entry.action,
      entry.provider,
      entry.model,
      entry.status,
      Math.max(0, Math.round(entry.latencyMs)),
      entry.promptTokens ?? null,
      entry.completionTokens ?? null,
      entry.totalTokens ?? null,
      sanitizeSecretText(entry.errorMessage || '').slice(0, 500),
      now
    );
    const row = sqlite.prepare('SELECT * FROM ai_usage_logs WHERE id = ?').get(Number(res.lastInsertRowid)) as Record<string, unknown>;
    return formatUsageRow(row);
  };

  const listUserAiUsageLogs = (ownerId: string, limit = 50): AiUsageLogRecord[] => {
    const rows = sqlite.prepare('SELECT * FROM ai_usage_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(ownerId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return rows.map(formatUsageRow);
  };

  const buildManagedRecords = (rows: Array<Record<string, unknown>>): AdminManagedAiConfigRecord[] => {
    const validRows = rows.filter((row) => !isLegacyLocalRuleRow(row));
    if (validRows.length === 0) return [];
    const baseList = validRows.map((row) => formatAiConfigRow(row, false, masterKey)!);
    const ids = baseList.map((base) => base.id);
    const placeholders = ids.map(() => '?').join(',');
    const dayStart = getBeijingDayStartIso();
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const usageRows = sqlite.prepare(`
      SELECT config_id,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS d7
      FROM ai_usage_logs
      WHERE config_id IN (${placeholders}) AND created_at >= ?
      GROUP BY config_id
    `).all(dayStart, sevenDaysAgo, sevenDaysAgo, ...ids) as Array<{ config_id: number; today: number; d7: number }>;
    const usageMap = new Map<number, { today: number; d7: number }>();
    for (const row of usageRows) usageMap.set(Number(row.config_id), { today: Number(row.today || 0), d7: Number(row.d7 || 0) });
    const targetIds = [...new Set(baseList.flatMap((base) => base.targetUserIds))];
    const userMap = new Map<string, { id: string; username: string; displayName: string }>();
    if (targetIds.length > 0) {
      const userRows = sqlite.prepare(`
        SELECT id, username, display_name FROM users WHERE id IN (${targetIds.map(() => '?').join(',')})
      `).all(...targetIds) as Array<{ id: string; username: string; display_name: string }>;
      for (const u of userRows) userMap.set(u.id, { id: u.id, username: u.username, displayName: u.display_name });
    }
    return baseList.map((base) => {
      const usage = usageMap.get(base.id);
      return {
        ...base,
        isGlobal: true,
        isManaged: true,
        isDefaultManaged: base.isActive,
        targetUsers: base.targetUserIds.map((id) => userMap.get(id)).filter((u): u is { id: string; username: string; displayName: string } => Boolean(u)),
        usageToday: usage?.today ?? 0,
        usage7d: usage?.d7 ?? 0
      };
    });
  };

  const enrichManagedConfig = (row: Record<string, unknown>): AdminManagedAiConfigRecord => buildManagedRecords([row])[0]!;

  const listGlobalAiConfigs = (): AdminManagedAiConfigRecord[] => {
    const rows = sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL ORDER BY is_active DESC, id ASC')
      .all(GLOBAL_AI_OWNER) as Array<Record<string, unknown>>;
    return buildManagedRecords(rows);
  };

  const getGlobalAiConfigById = (id: number, includeSecret = false): (AiConfigRecord & { apiKey: string }) | null => {
    const row = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(id, GLOBAL_AI_OWNER) as
      | Record<string, unknown>
      | undefined;
    if (!row || isLegacyLocalRuleRow(row)) return null;
    return formatAiConfigRow(row, includeSecret, masterKey);
  };

  const upsertGlobalAiConfig: AiRepo['upsertGlobalAiConfig'] = (input) =>
    runInTransaction(() => {
      const preset = PROVIDER_PRESETS[input.provider] || PROVIDER_PRESETS.custom;
      const existing = (input.id
        ? sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ?').get(input.id, GLOBAL_AI_OWNER)
        : sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND name = ?').get(GLOBAL_AI_OWNER, input.name)) as
        | Record<string, unknown>
        | undefined;
      const incomingKey = String(input.apiKey ?? '').trim();
      const isEncryptedKey = incomingKey.startsWith('enc:v1:');
      if (isEncryptedKey) {
        throw new HttpStatusError(400, 'API Key 不能为密文格式，请填写明文密钥');
      }
      const hasPlainIncomingKey = Boolean(incomingKey) && !incomingKey.includes('****') && !/^\*+$/.test(incomingKey);
      const nextBaseUrl = input.baseUrl || preset.baseUrl;
      const sameEndpoint = Boolean(existing)
        && String(existing!.base_url || '') === nextBaseUrl
        && String(existing!.provider || '') === input.provider;
      const finalApiKey = hasPlainIncomingKey
        ? encrypt(incomingKey)
        : (sameEndpoint ? String(existing!.api_key || '') : '');
      const now = nextTimestamp();
      const enabled = input.enabled !== undefined ? input.enabled : (existing ? Boolean(existing.enabled) : true);
      const scope = input.distributionScope ?? (String(existing?.distribution_scope || 'all_users') as AiConfigRecord['distributionScope']);
      const targetUserIds = input.targetUserIds ?? (existing?.target_user_ids_json ? JSON.parse(String(existing.target_user_ids_json)) : []);
      const shouldActivate = input.isActive !== undefined ? input.isActive : (!existing && enabled);

      if (shouldActivate) {
        sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(GLOBAL_AI_OWNER);
      }

      let id: number;
      if (existing) {
        id = Number(existing.id);
        sqlite.prepare(`
          UPDATE ai_configs
          SET name = ?, provider = ?, base_url = ?, api_key = ?, model = ?,
              context_window = ?, reasoning_effort = ?, is_active = ?, enabled = ?,
              distribution_scope = ?, target_user_ids_json = ?, description = ?,
              updated_at = ?, deleted_at = NULL
          WHERE id = ? AND owner_id = ?
        `).run(
          input.name,
          input.provider,
          nextBaseUrl,
          finalApiKey,
          input.model || preset.defaultModel,
          input.contextWindow ?? Number(existing.context_window || preset.defaultContextWindow),
          input.reasoningEffort ?? String(existing.reasoning_effort || preset.defaultReasoningEffort),
          shouldActivate ? 1 : (enabled && existing.is_active ? 1 : 0),
          enabled ? 1 : 0,
          scope,
          JSON.stringify(targetUserIds),
          input.description ?? String(existing.description || ''),
          now,
          id,
          GLOBAL_AI_OWNER
        );
      } else {
        const res = sqlite.prepare(`
          INSERT INTO ai_configs (
            owner_id, name, provider, base_url, api_key, model, temperature, max_tokens,
            context_window, max_output_tokens, reasoning_effort, is_active, enabled,
            distribution_scope, target_user_ids_json, description, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        `).run(
          GLOBAL_AI_OWNER,
          input.name,
          input.provider,
          nextBaseUrl,
          finalApiKey,
          input.model || preset.defaultModel,
          null,
          input.contextWindow ?? preset.defaultContextWindow,
          input.reasoningEffort ?? preset.defaultReasoningEffort,
          shouldActivate ? 1 : 0,
          enabled ? 1 : 0,
          scope,
          JSON.stringify(targetUserIds),
          input.description || '',
          now,
          now
        );
        id = Number(res.lastInsertRowid);
      }
      return enrichManagedConfig(sqlite.prepare('SELECT * FROM ai_configs WHERE id = ?').get(id) as Record<string, unknown>);
    });

  const activateGlobalAiConfig = (id: number): AdminManagedAiConfigRecord =>
    runInTransaction(() => {
      const target = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ? AND deleted_at IS NULL').get(id, GLOBAL_AI_OWNER) as
        | Record<string, unknown>
        | undefined;
      if (!target) throw new HttpStatusError(404, `未找到托管 AI 配置 ID: ${id}`);
      sqlite.prepare('UPDATE ai_configs SET is_active = 0 WHERE owner_id = ?').run(GLOBAL_AI_OWNER);
      sqlite.prepare('UPDATE ai_configs SET is_active = 1, enabled = 1, updated_at = ? WHERE id = ? AND owner_id = ?')
        .run(nextTimestamp(), id, GLOBAL_AI_OWNER);
      return enrichManagedConfig(sqlite.prepare('SELECT * FROM ai_configs WHERE id = ?').get(id) as Record<string, unknown>);
    });

  const deleteGlobalAiConfig = (id: number): { deleted: boolean; id: number } => {
    const now = nextTimestamp();
    const res = sqlite.prepare('UPDATE ai_configs SET deleted_at = ?, is_active = 0, enabled = 0, updated_at = ? WHERE id = ? AND owner_id = ? AND deleted_at IS NULL')
      .run(now, now, id, GLOBAL_AI_OWNER);
    return { deleted: Number(res.changes) > 0, id };
  };

  const recordGlobalAiTestResult = (id: number, res: { ok: boolean; latencyMs: number; error?: string }): AdminManagedAiConfigRecord => {
    const now = nextTimestamp();
    sqlite.prepare(`
      UPDATE ai_configs
      SET last_tested_at = ?, last_test_ok = ?, last_test_latency_ms = ?, last_test_error = ?, updated_at = ?
      WHERE id = ? AND owner_id = ?
    `).run(now, res.ok ? 1 : 0, Math.max(0, Math.round(res.latencyMs)), sanitizeSecretText(res.error || '').slice(0, 500), now, id, GLOBAL_AI_OWNER);
    const row = sqlite.prepare('SELECT * FROM ai_configs WHERE id = ? AND owner_id = ?').get(id, GLOBAL_AI_OWNER) as Record<string, unknown> | undefined;
    if (!row) throw new HttpStatusError(404, `未找到托管 AI 配置 ID: ${id}`);
    return enrichManagedConfig(row);
  };

  const listAdminAiUsageLogs: AiRepo['listAdminAiUsageLogs'] = (query = {}) => {
    const where: string[] = ['is_managed = 1'];
    const params: Array<string | number> = [];
    if (query.configId) {
      where.push('config_id = ?');
      params.push(query.configId);
    }
    if (query.userId) {
      where.push('user_id = ?');
      params.push(query.userId);
    }
    if (query.action) {
      where.push('action = ?');
      params.push(query.action);
    }
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }
    if (query.since) {
      where.push('created_at >= ?');
      params.push(query.since);
    }
    if (query.until) {
      where.push('created_at <= ?');
      params.push(query.until);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number((sqlite.prepare(`SELECT COUNT(*) AS cnt FROM ai_usage_logs ${whereSql}`).get(...params) as { cnt: number }).cnt);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const offset = Math.max(0, Number(query.offset) || 0);
    const rows = sqlite.prepare(`SELECT * FROM ai_usage_logs ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Array<Record<string, unknown>>;
    return { items: rows.map(formatUsageRow), total, limit, offset };
  };

  /**
   * Batch-compute managed/personal AI access summaries for many users with a fixed number of SQL queries,
   * replacing per-user N+1 queries in admin overview and user directory listing.
   *
   * @param users Target user id/role pairs.
   * @returns Map keyed by user id.
   */
  const computeUsersAiAccessBatch: AiRepo['computeUsersAiAccessBatch'] = (users) => {
    const result = new Map<string, { aiAccessMode: 'personal' | 'managed_targeted' | 'managed_global' | 'none'; aiEffectiveLabel: string }>();
    if (users.length === 0) return result;
    const policy = getAiPolicy();
    const personalOwners = new Set<string>();
    if (policy.allowUserCustomAi || users.some((u) => u.role === 'admin')) {
      const rows = sqlite.prepare('SELECT DISTINCT owner_id, provider FROM ai_configs WHERE deleted_at IS NULL AND is_active = 1')
        .all() as Array<{ owner_id: string; provider: string }>;
      for (const row of rows) {
        if (!isLegacyLocalRuleRow(row)) personalOwners.add(row.owner_id);
      }
    }
    const globalRows = policy.enabled
      ? sqlite.prepare(`
          SELECT * FROM ai_configs
          WHERE owner_id = ? AND deleted_at IS NULL AND enabled = 1
          ORDER BY is_active DESC, id ASC
        `).all(GLOBAL_AI_OWNER) as Array<Record<string, unknown>>
      : [];
    const parsedGlobals = globalRows.filter((row) => !isLegacyLocalRuleRow(row)).map((row) => {
      const scope = String(row.distribution_scope || 'all_users');
      const targets = scope === 'selected_users' && row.target_user_ids_json
        ? (JSON.parse(String(row.target_user_ids_json)) as string[])
        : [];
      return { row, scope, targets };
    });
    for (const user of users) {
      if ((user.role === 'admin' || policy.allowUserCustomAi) && personalOwners.has(user.id)) {
        result.set(user.id, { aiAccessMode: 'personal', aiEffectiveLabel: '个人自配 AI' });
        continue;
      }
      const eligible = parsedGlobals.filter((g) => {
        if (g.scope === 'admins_only') return user.role === 'admin';
        if (g.scope === 'selected_users') return g.targets.includes(user.id);
        return true;
      });
      if (eligible.length > 0) {
        const targeted = eligible.find((g) => g.scope === 'selected_users');
        const chosen = targeted ?? eligible.find((g) => Boolean(g.row.is_active)) ?? eligible[0]!;
        result.set(user.id, {
          aiAccessMode: targeted ? 'managed_targeted' : 'managed_global',
          aiEffectiveLabel: `托管：${String(chosen.row.name)}`
        });
      } else {
        result.set(user.id, { aiAccessMode: 'none', aiEffectiveLabel: '未配置' });
      }
    }
    return result;
  };

  const computeUserAiAccess: AiRepo['computeUserAiAccess'] = (userId, role) =>
    computeUsersAiAccessBatch([{ id: userId, role }]).get(userId)!;

  const getManagedAiStats = (): AdminManagedAiStats => {
    const globalRows = (sqlite.prepare('SELECT * FROM ai_configs WHERE owner_id = ? AND deleted_at IS NULL').all(GLOBAL_AI_OWNER) as Array<Record<string, unknown>>)
      .filter((row) => !isLegacyLocalRuleRow(row));
    const enabledRows = globalRows.filter((r) => Boolean(r.enabled));
    const healthyRows = enabledRows.filter((r) => r.last_test_ok !== 0);

    const activeUsers = sqlite.prepare("SELECT id, role FROM users WHERE status = 'active'").all() as Array<{ id: string; role: UserRole }>;
    const accessMap = computeUsersAiAccessBatch(activeUsers);
    let coveredByManaged = 0;
    let usingPersonal = 0;
    let uncovered = 0;
    for (const u of activeUsers) {
      const access = accessMap.get(u.id)!;
      if (access.aiAccessMode === 'personal') usingPersonal += 1;
      else if (access.aiAccessMode === 'none') uncovered += 1;
      else coveredByManaged += 1;
    }

    const dayStart = getBeijingDayStartIso();
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const callsToday = Number((sqlite.prepare('SELECT COUNT(*) AS cnt FROM ai_usage_logs WHERE is_managed = 1 AND created_at >= ?').get(dayStart) as { cnt: number }).cnt);
    const activeUsersToday = Number((sqlite.prepare('SELECT COUNT(DISTINCT user_id) AS cnt FROM ai_usage_logs WHERE is_managed = 1 AND created_at >= ?').get(dayStart) as { cnt: number }).cnt);
    const stats7d = sqlite.prepare(`
      SELECT COUNT(*) AS total, SUM(CASE WHEN status <> 'ok' THEN 1 ELSE 0 END) AS errs, AVG(latency_ms) AS avg_lat
      FROM ai_usage_logs WHERE is_managed = 1 AND created_at >= ?
    `).get(sevenDaysAgo) as { total: number; errs: number | null; avg_lat: number | null };
    const calls7d = Number(stats7d.total || 0);
    const errs7d = Number(stats7d.errs || 0);

    return {
      totalManagedConfigs: globalRows.length,
      enabledManagedConfigs: enabledRows.length,
      healthyManagedConfigs: healthyRows.length,
      activeUsersTotal: activeUsers.length,
      coveredByManagedUsers: coveredByManaged,
      usingPersonalAiUsers: usingPersonal,
      uncoveredUsers: uncovered,
      callsToday,
      calls7d,
      activeUsersToday,
      errorRate7d: calls7d > 0 ? Math.round((errs7d / calls7d) * 10000) / 10000 : 0,
      avgLatencyMs7d: Math.round(Number(stats7d.avg_lat || 0))
    };
  };

  return {
    getAiPolicy,
    updateAiPolicy,
    isForceManaged,
    listUserAiConfigs,
    getUserAiConfigById,
    upsertPersonalAiConfig,
    activateUserAiConfig,
    deletePersonalAiConfig,
    resolveActiveRuntimeConfig,
    buildAiStatus,
    getManagedAiQuotaStatus,
    recordAiUsageLog,
    listUserAiUsageLogs,
    listGlobalAiConfigs,
    getGlobalAiConfigById,
    upsertGlobalAiConfig,
    activateGlobalAiConfig,
    deleteGlobalAiConfig,
    recordGlobalAiTestResult,
    listAdminAiUsageLogs,
    getManagedAiStats,
    computeUserAiAccess,
    computeUsersAiAccessBatch
  };
}
