import { encodeSyncBatches, filterSyncSnapshot, findSyncConflicts } from '../../web/sync-batches.mjs';

export const SYNC_PROTOCOL_VERSION = 2;

/**
 * 判断同步目标是否为本机或内网地址（允许 HTTP，公网仍要求 HTTPS）。
 *
 * @param {string} hostname URL 主机名
 * @returns {boolean} 是否为回环、私网或链路本地地址
 */
function isPrivateSyncHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.local') || !host.includes('.')
    || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host)
    || host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host);
}

/**
 * 服务器端多端双向增量同步合并核心（协议版本 v2）：
 * 基于 updated_at 执行 Last-Write-Wins（含软删除墓碑传播）、对话记录按 client_uid 幂等去重、
 * 合并策略版本历史且不破坏对方激活策略；AI 配置连同 API Key 一起同步，写入数据库时按服务端密钥加密。
 *
 * @param {object} db createDatabase() 返回的数据库实例
 * @param {string} ownerId 当前已认证用户 ID
 * @param {object} [payload] 客户端同步载荷
 * @param {number} [payload.protocolVersion=1] 客户端声明的同步协议版本
 * @param {string|null} [payload.since] 上次同步服务端时间戳（为空则全量下发）
 * @param {boolean} [payload.keyBackfill=false] 客户端是否要求全量补全 AI 配置的 Key
 * @param {'local'|'cloud'} [payload.conflictPolicy] 登录合并冲突时的保留方向
 * @param {{readings?: string[], verifications?: string[], aiConfigs?: string[]}} [payload.conflictKeys] 冲突主键
 * @param {object} [payload.items] 客户端推送的各类增量记录
 * @returns {{ ok: boolean, protocolVersion: number, clientProtocolVersion: number, serverTime: string, stats: { pushed: number, pulled: number, merged: number }, report: object, changes: object }} 合并结果、批量幂等报告与下发增量
 */
export function mergeSyncPayload(db, ownerId, payload = {}) {
  if (!ownerId || ownerId === 'local') {
    throw new Error('双向云同步必须绑定已登录用户账号');
  }
  const clientProtocolVersion = Number.isInteger(Number(payload.protocolVersion)) && Number(payload.protocolVersion) >= 1
    ? Number(payload.protocolVersion)
    : 1;
  const since = payload.since && String(payload.since).trim() ? String(payload.since).trim() : null;
  const incoming = payload.items && typeof payload.items === 'object' ? payload.items : {};

  const keyBackfill = payload.keyBackfill === true;
  const conflictPolicy = payload.conflictPolicy === 'local' || payload.conflictPolicy === 'cloud' ? payload.conflictPolicy : null;
  const conflictKeys = payload.conflictKeys && typeof payload.conflictKeys === 'object' ? payload.conflictKeys : null;
  const incomingForApply = conflictPolicy === 'cloud' && conflictKeys ? filterSyncSnapshot(incoming, conflictKeys) : incoming;
  const applyResult = db.applySyncRecords(ownerId, incomingForApply, { forceKeys: conflictPolicy === 'local' ? conflictKeys : null });
  const serverTime = db.nextTimestamp();
  const snapshot = db.exportSyncSnapshot(ownerId, since, { fullAiConfigs: keyBackfill });

  // 若携带 since 且存在服务端版本胜出的冲突记录，补拉全量对应条目回传客户端完成收敛
  const hasServerWins = applyResult.serverWins.readings.size > 0
    || applyResult.serverWins.verifications.size > 0
    || applyResult.serverWins.strategies.size > 0
    || applyResult.serverWins.aiConfigs.size > 0;

  if (since && hasServerWins) {
    const full = db.exportSyncSnapshot(ownerId, null);
    const appendMissing = (targetList, fullList, winSet, keyFn) => {
      if (winSet.size === 0) return;
      const present = new Set(targetList.map(keyFn));
      for (const item of fullList) {
        const key = keyFn(item);
        if (winSet.has(key) && !present.has(key)) {
          targetList.push(item);
          present.add(key);
        }
      }
    };
    appendMissing(snapshot.readings, full.readings, applyResult.serverWins.readings, (r) => r.chartId);
    appendMissing(snapshot.verifications, full.verifications, applyResult.serverWins.verifications, (v) => v.chartId);
    appendMissing(snapshot.strategies, full.strategies, applyResult.serverWins.strategies, (s) => s.version);
    appendMissing(snapshot.aiConfigs, full.aiConfigs, applyResult.serverWins.aiConfigs, (c) => c.name);
  }

  const changes = {
    readings: snapshot.readings.filter((r) => !applyResult.acceptedKeys.readings.has(r.chartId) && !applyResult.unchangedKeys.readings.has(r.chartId)),
    verifications: snapshot.verifications.filter((v) => !applyResult.acceptedKeys.verifications.has(v.chartId) && !applyResult.unchangedKeys.verifications.has(v.chartId)),
    interpretations: snapshot.interpretations.filter((i) => !applyResult.acceptedKeys.interpretations.has(i.clientUid) && !applyResult.unchangedKeys.interpretations.has(i.clientUid)),
    strategies: snapshot.strategies.filter((s) => !applyResult.acceptedKeys.strategies.has(s.version) && !applyResult.unchangedKeys.strategies.has(s.version)),
    aiConfigs: snapshot.aiConfigs.filter((c) => !applyResult.acceptedKeys.aiConfigs.has(c.name) && !applyResult.unchangedKeys.aiConfigs.has(c.name))
  };

  if (conflictPolicy === 'cloud' && conflictKeys) {
    const full = db.exportSyncSnapshot(ownerId, null);
    const appendConflict = (entity, keyFn) => {
      const keySet = new Set((conflictKeys[entity] || []).map(String));
      if (!keySet.size) return;
      const present = new Set(changes[entity].map((record) => String(keyFn(record))));
      for (const record of full[entity] || []) {
        const key = String(keyFn(record));
        if (keySet.has(key) && !present.has(key)) {
          changes[entity].push(record);
          present.add(key);
        }
      }
    };
    appendConflict('readings', (r) => r.chartId);
    appendConflict('verifications', (v) => v.chartId);
    appendConflict('aiConfigs', (c) => c.name);
  }

  const pushed = applyResult.acceptedCount;
  const pulled = changes.readings.length
    + changes.verifications.length
    + changes.interpretations.length
    + changes.strategies.length
    + changes.aiConfigs.length;

  const byEntity = {
    readings: {
      accepted: applyResult.acceptedKeys.readings.size,
      unchanged: applyResult.unchangedKeys.readings.size,
      serverWins: applyResult.serverWins.readings.size,
      pulled: changes.readings.length
    },
    verifications: {
      accepted: applyResult.acceptedKeys.verifications.size,
      unchanged: applyResult.unchangedKeys.verifications.size,
      serverWins: applyResult.serverWins.verifications.size,
      pulled: changes.verifications.length
    },
    interpretations: {
      accepted: applyResult.acceptedKeys.interpretations.size,
      unchanged: applyResult.unchangedKeys.interpretations.size,
      serverWins: 0,
      pulled: changes.interpretations.length
    },
    strategies: {
      accepted: applyResult.acceptedKeys.strategies.size,
      unchanged: applyResult.unchangedKeys.strategies.size,
      serverWins: applyResult.serverWins.strategies.size,
      pulled: changes.strategies.length
    },
    aiConfigs: {
      accepted: applyResult.acceptedKeys.aiConfigs.size,
      unchanged: applyResult.unchangedKeys.aiConfigs.size,
      serverWins: applyResult.serverWins.aiConfigs.size,
      pulled: changes.aiConfigs.length
    }
  };

  const conflictCount = byEntity.readings.serverWins
    + byEntity.verifications.serverWins
    + byEntity.strategies.serverWins
    + byEntity.aiConfigs.serverWins;
  const unchangedCount = byEntity.readings.unchanged
    + byEntity.verifications.unchanged
    + byEntity.interpretations.unchanged
    + byEntity.strategies.unchanged
    + byEntity.aiConfigs.unchanged;

  return {
    ok: true,
    protocolVersion: SYNC_PROTOCOL_VERSION,
    clientProtocolVersion,
    strategyDeployment: db.getStrategyDeployment(ownerId),
    serverTime,
    stats: { pushed, pulled, merged: pushed + pulled },
    report: {
      byEntity,
      conflictCount,
      unchangedCount,
      idempotent: pushed === 0 && pulled === 0
    },
    changes
  };
}

/**
 * 读取远程账号的完整同步快照，不写入本地数据。
 *
 * @param {{remoteUrl: string, authToken: string}} state 已连接的同步状态
 * @returns {Promise<object>} 云端下发的各类记录
 */
async function fetchRemoteSyncSnapshot(state) {
  const remoteUrl = state.remoteUrl.replace(/\/+$/, '');
  const res = await fetch(`${remoteUrl}/api/sync/snapshot`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${state.authToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30000)
  });
  const text = await res.text();
  const data = text.trim().startsWith('{') ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.error || `读取云端快照失败 (HTTP ${res.status})`);
  if (data.ok !== true || !data.changes) throw new Error('云端未返回有效的同步快照');
  return data.changes;
}

/**
 * 登录前预检本机与云端的冲突，不写入任何数据。
 *
 * @param {object} localDb 本地 SQLite 数据库实例
 * @returns {Promise<{ total: number, byEntity: Record<string, number>, keys: Record<string, string[]> }>} 冲突统计与主键
 */
export async function previewRemoteSync(localDb) {
  const state = localDb.getSyncState({ includeToken: true });
  if (!state.connected || !state.remoteUrl || !state.authToken) {
    throw new Error('尚未连接远程账号服务器');
  }
  const remoteChanges = await fetchRemoteSyncSnapshot(state);
  const localSnapshot = localDb.exportSyncSnapshot('local', null, { fullAiConfigs: true });
  return findSyncConflicts(localSnapshot, remoteChanges);
}

/**
 * 执行本地运行版 SQLite（owner_id='local'）与已连接远程账号服务器之间的一次完整双向增量同步（协议 v2 + 指数退避重试）。
 * 首次或升级后的同步会全量补全 AI 配置 Key，完成后改回增量；针对瞬时网络抖动、HTTP 429 与 5xx 执行指数退避重试。
 *
 * @param {object} localDb 本地桌面/运行版 SQLite 数据库实例
 * @param {object} [options] 同步选项
 * @param {'local'|'cloud'} [options.conflictPolicy] 首次登录冲突时保留本机或云端
 * @param {{readings?: string[], verifications?: string[], aiConfigs?: string[]}} [options.conflictKeys] 冲突主键
 * @param {number} [options.maxRetries=3] 瞬时错误最大重试次数
 * @param {number} [options.baseDelayMs=300] 指数退避基础间隔毫秒数
 * @returns {Promise<{ ok: boolean, protocolVersion: number, attempts: number, remoteUrl: string, user: object, syncedAt: string, serverTime: string, stats: { pushed: number, pulled: number, merged: number }, serverStats: object, report: object|null, sync: object }>} 同步报告
 */
export async function syncLocalDbWithRemote(localDb, { conflictPolicy, conflictKeys, maxRetries = 3, baseDelayMs = 300 } = {}) {
  const state = localDb.getSyncState({ includeToken: true });
  if (!state.connected || !state.remoteUrl || !state.authToken) {
    throw new Error('尚未连接远程账号服务器，请先登录或注册远程同步账号');
  }

  const keyBackfill = !state.keyBackfillDone;
  const remoteUrl = state.remoteUrl.replace(/\/+$/, '');
  const remoteParsed = URL.canParse(remoteUrl) ? new URL(remoteUrl) : null;
  const remotePrivate = remoteParsed && isPrivateSyncHost(remoteParsed.hostname);
  if (!remoteParsed || (remoteParsed.protocol !== 'https:' && !(remoteParsed.protocol === 'http:' && remotePrivate))) {
    throw new Error('同步载荷包含 API Key，公网服务器必须使用 HTTPS；本机与内网地址可用 HTTP');
  }
  if (conflictPolicy === 'local' && conflictKeys && typeof localDb.touchSyncRecords === 'function') {
    localDb.touchSyncRecords(conflictKeys);
  }
  let localSnapshot = localDb.exportSyncSnapshot('local', state.lastSyncedAt, { fullAiConfigs: keyBackfill, aiConfigsSince: state.aiConfigsSyncedAt });
  if (conflictPolicy === 'cloud' && conflictKeys) {
    localSnapshot = filterSyncSnapshot(localSnapshot, conflictKeys);
  }
  const batches = encodeSyncBatches({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    since: state.lastSyncedAt,
    keyBackfill,
    ...(conflictPolicy ? { conflictPolicy, conflictKeys } : {}),
    items: localSnapshot
  });

  const retryLimit = Math.max(0, Math.min(5, Math.floor(Number(maxRetries) || 0)));
  const delayBase = Math.max(50, Number(baseDelayMs) || 300);
  let data, attempts = 0, pulled = 0, pushed = 0, batchSince = state.lastSyncedAt;
  for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
    const rawBatchJson = batches[batchIdx];
    const bodyJson = batchIdx === 0 || !batchSince
      ? rawBatchJson
      : JSON.stringify({ ...JSON.parse(rawBatchJson), since: batchSince });
    let res = null;


    for (let attempt = 0; attempt <= retryLimit; attempt++) {
      if (attempt && localDb.getSyncState({ includeToken: true }).authToken !== state.authToken) {
        throw new Error('同步期间账号连接已变更，已取消重试');
      }
      attempts++;
      let fetchError = null;
      try {
        res = await fetch(`${remoteUrl}/api/sync/merge`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${state.authToken}`
          },
          body: bodyJson,
          redirect: 'error',
          signal: AbortSignal.timeout(30000)
        });
      } catch (err) {
        fetchError = err;
      }

      if (fetchError) {
        if (attempt < retryLimit) {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, delayBase * (2 ** attempt)));
          continue;
        }
        throw new Error(`远程同步网络请求失败（已重试 ${attempt} 次）: ${fetchError.message}`);
      }

      const rawText = await res.text();
      data = rawText.trim().startsWith('{') ? JSON.parse(rawText) : {};
      if (res.ok) break;

      if (res.status === 401) {
        throw new Error(data.error || '远程账号会话已过期，请重新登录连接');
      }

      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < retryLimit) {
        const retryAfterHeader = Number(res.headers.get('retry-after'));
        const waitMs = res.status === 429 && Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
          ? Math.min(10000, retryAfterHeader * 1000)
          : delayBase * (2 ** attempt);
        await new Promise((resolveDelay) => setTimeout(resolveDelay, waitMs));
        continue;
      }

      throw new Error(data.error || `远程同步失败 (HTTP ${res.status})`);
    }

    if (data?.ok !== true || typeof data.serverTime !== 'string' || !Number.isFinite(Date.parse(data.serverTime))
        || !['pushed', 'pulled', 'merged'].every(key => Number.isSafeInteger(data.stats?.[key]) && data.stats[key] >= 0)
        || !['readings', 'verifications', 'interpretations', 'strategies', 'aiConfigs'].every(key => Array.isArray(data.changes?.[key]))) {
      throw new Error('同步服务器未返回有效的合并回执，请检查 API 地址与反向代理配置');
    }
    const current = localDb.getSyncState({ includeToken: true });
    if (!current.connected || current.authToken !== state.authToken || current.remoteUrl !== state.remoteUrl
        || current.user?.id !== state.user?.id) {
      throw new Error('同步期间账号连接已变更，已忽略旧会话的回执');
    }
    const localApply = localDb.runInTransaction(() => {
      const incoming = data.strategyDeployment ? { ...data.changes, strategies: [...data.changes.strategies, data.strategyDeployment.strategy] } : data.changes;
      const applied = localDb.applySyncRecords('local', incoming, {
        acceptClearReceipts: true,
        forceKeys: conflictPolicy === 'cloud' ? conflictKeys : null
      });
      if (localDb.receiveStrategyDeployment('local', data.strategyDeployment)) applied.acceptedCount++;
      return applied;
    });
    pulled += localApply.acceptedCount;
    pushed += data.stats.pushed;
    batchSince = data.serverTime;
  }
  const syncedAt = data.serverTime;
  const configMarker = (localSnapshot.aiConfigs || []).reduce((max, cfg) => {
    const ts = cfg.updatedAt || cfg.createdAt || '';
    return ts > max ? ts : max;
  }, state.aiConfigsSyncedAt || '');
  const sync = localDb.setSyncState({ lastSyncedAt: syncedAt, syncAiKeys: true, keyBackfillDone: true, aiConfigsSyncedAt: configMarker });

  return {
    ok: true,
    protocolVersion: Number(data.protocolVersion || SYNC_PROTOCOL_VERSION),
    attempts,
    remoteUrl,
    user: state.user,
    syncedAt,
    serverTime: syncedAt,
    stats: { pushed, pulled, merged: pushed + pulled },
    serverStats: data.stats || { pushed, pulled, merged: pushed + pulled },
    report: data.report || null,
    sync
  };
}

/**
 * 本地运行版连接远程账号服务器（支持登录或注册，透传邀请码与申请说明），若注册进入待审核态则友好返回回执，
 * 激活态则保存连接会话至本地 sync_state 并立即触发首次双向同步。
 *
 * @param {object} localDb 本地桌面/运行版 SQLite 数据库实例
 * @param {object} options 连接参数
 * @param {string} options.remoteUrl 远程服务器根地址（如 https://example.com）
 * @param {'login'|'register'} [options.mode='login'] 认证方式
 * @param {string} [options.account] 登录账号（用户名或邮箱）
 * @param {string} [options.username] 注册用户名
 * @param {string} [options.email] 注册邮箱（可选）
 * @param {string} options.password 密码
 * @param {string} [options.displayName] 注册昵称（可选）
 * @param {string} [options.inviteCode] 注册邀请码（可选）
 * @param {string} [options.registerNote] 注册审核申请说明（可选）
 * @param {boolean} [options.preview=false] 只完成登录并保存连接状态，不立即同步
 * @param {boolean} [options.autoSync=true] 是否开启自动同步标记
 * @param {string} [options.deviceLabel='desktop-local-app'] 设备标识
 * @returns {Promise<object>} 连接与首次同步结果（或待审核回执）
 */
export async function connectRemoteAccount(localDb, {
  remoteUrl,
  mode = 'login',
  account,
  username,
  email,
  password,
  displayName,
  inviteCode,
  registerNote,
  preview = false,
  claimLocalData = false,
  autoSync = true,
  deviceLabel = 'desktop-local-app'
} = {}) {
  const url = URL.canParse(remoteUrl) ? new URL(remoteUrl) : null;
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请提供合法的远程服务器地址（需以 http:// 或 https:// 开头）');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isPrivateSyncHost(url.hostname))) {
    throw new Error('同步载荷包含 API Key，公网服务器必须使用 HTTPS；本机与内网地址可用 HTTP');
  }
  const cleanUrl = url.href.replace(/\/+$/, '');
  if (!password) {
    throw new Error('请填写账号密码');
  }

  localDb.checkDesktopSyncDestination(cleanUrl);
  const authMode = mode === 'register' ? 'register' : 'login';
  const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
  const reqBody = authMode === 'register'
    ? {
      username: String(username || account || '').trim(),
      email: email ? String(email).trim() : undefined,
      password,
      displayName: String(displayName || username || account || '').trim(),
      inviteCode: inviteCode ? String(inviteCode).trim() : undefined,
      registerNote: registerNote ? String(registerNote).trim() : undefined,
      deviceLabel
    }
    : {
      account: String(account || username || email || '').trim(),
      password,
      deviceLabel
    };

  let res;
  try {
    res = await fetch(`${cleanUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqBody),
      redirect: 'error',
      signal: AbortSignal.timeout(20000)
    });
  } catch (err) {
    const reason = err?.cause?.code || err?.message || '网络不可达';
    throw new Error(`无法连接远程服务器（${cleanUrl}）：${reason}`);
  }
  const rawText = await res.text();
  const authData = rawText.trim().startsWith('{') ? JSON.parse(rawText) : {};
  if (res.ok && authData.pendingApproval === true) {
    return {
      ok: true,
      connected: false,
      pendingApproval: true,
      status: 'pending',
      remoteUrl: cleanUrl,
      user: authData.user || null,
      message: authData.message || '注册申请已提交，请等待管理员审核通过后登录'
    };
  }
  if (!res.ok || !authData.token || !authData.user) {
    throw new Error(authData.error || `连接远程账号失败 (HTTP ${res.status})`);
  }

  const previous = localDb.getSyncState({ includeToken: false });
  const sameAccount = Boolean(previous.connected && previous.remoteUrl === cleanUrl && previous.user?.id === authData.user.id);
  localDb.setSyncState({
    remoteUrl: cleanUrl,
    user: authData.user,
    claimLocalData: claimLocalData === true,
    authToken: authData.token,
    lastSyncedAt: sameAccount ? previous.lastSyncedAt : null,
    autoSync: autoSync !== false,
    syncAiKeys: true,
    keyBackfillDone: sameAccount ? previous.keyBackfillDone : false,
    aiConfigsSyncedAt: sameAccount ? previous.aiConfigsSyncedAt : ''
  });

  if (preview) {
    return {
      ok: true,
      connected: true,
      preview: true,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      remoteUrl: cleanUrl,
      user: authData.user,
      sync: localDb.getSyncState()
    };
  }

  const syncResult = await syncLocalDbWithRemote(localDb);
  return {
    ok: true,
    connected: true,
    protocolVersion: syncResult.protocolVersion,
    remoteUrl: cleanUrl,
    user: authData.user,
    serverTime: syncResult.syncedAt,
    sync: localDb.getSyncState(),
    syncResult
  };
}
