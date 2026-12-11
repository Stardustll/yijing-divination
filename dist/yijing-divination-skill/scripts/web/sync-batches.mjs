/**
 * 按最终 JSON 的 UTF-8 字节数分批。先传策略、卦录，再传依赖它们的验卦和对话；
 * 每批保持协议 v2，只有最后一次成功才允许调用端提交游标。
 * @param {object} envelope 含 items 的同步请求
 * @param {number} limit 单个请求体字节上限
 * @returns {string[]} 已序列化的同步请求
 */
export function encodeSyncBatches(envelope, limit = 2 * 1024 * 1024) {
  const encoder = new TextEncoder();
  const types = ['strategies', 'readings', 'verifications', 'interpretations', 'aiConfigs'];
  const empty = Object.fromEntries(types.map(type => [type, []]));
  const overhead = encoder.encode(JSON.stringify({ ...envelope, items: empty })).length;
  const batches = [];
  let items = structuredClone(empty), size = overhead;
  for (const type of types) {
    for (const record of envelope.items[type] || []) {
      const bytes = encoder.encode(JSON.stringify(record)).length;
      if (overhead + bytes > limit) throw Object.assign(new Error('单条同步记录超过请求上限，未提交同步进度'), { status: 413 });
      if (size + bytes + Number(items[type].length > 0) > limit) {
        batches.push(JSON.stringify({ ...envelope, items }));
        items = structuredClone(empty);
        size = overhead;
      }
      size += bytes + Number(items[type].length > 0);
      items[type].push(record);
    }
  }
  batches.push(JSON.stringify({ ...envelope, items }));
  return batches;
}

const CONFLICT_ENTITY_KEYS = {
  readings: 'chartId',
  verifications: 'chartId',
  aiConfigs: 'name'
};

/**
 * 将值递归排序后序列化，用于比较两端记录内容是否一致。
 * @param {unknown} value 待序列化的值
 * @returns {unknown} 键顺序稳定的副本
 */
function sortSyncValue(value) {
  if (Array.isArray(value)) return value.map(sortSyncValue);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((acc, key) => {
      if (value[key] !== undefined) acc[key] = sortSyncValue(value[key]);
      return acc;
    }, {});
  }
  return value;
}

/**
 * 比较记录内容，忽略同步时间戳本身。
 * @param {object} record 同步记录
 * @returns {string} 稳定序列化结果
 */
function syncRecordSignature(record, ignoreFields = []) {
  const { updatedAt, ...rest } = record || {};
  for (const field of ignoreFields) delete rest[field];
  return JSON.stringify(sortSyncValue(rest));
}

/**
 * 对比本地快照与云端变更，找出同一实体的同一主键但内容不同的记录。
 * @param {object} localSnapshot 本地同步快照
 * @param {object} remoteChanges 云端下发变更
 * @returns {{ total: number, byEntity: Record<string, number>, keys: Record<string, string[]> }} 冲突统计与主键
 */
export function findSyncConflicts(localSnapshot = {}, remoteChanges = {}, { ignoreMissingLocalApiKey = false } = {}) {
  const result = {
    total: 0,
    byEntity: Object.fromEntries(Object.keys(CONFLICT_ENTITY_KEYS).map((entity) => [entity, 0])),
    keys: Object.fromEntries(Object.keys(CONFLICT_ENTITY_KEYS).map((entity) => [entity, []]))
  };
  for (const [entity, keyField] of Object.entries(CONFLICT_ENTITY_KEYS)) {
    const localMap = new Map((localSnapshot[entity] || [])
      .map((record) => [String(record?.[keyField] || ''), record])
      .filter(([key]) => key));
    const remoteMap = new Map((remoteChanges[entity] || [])
      .map((record) => [String(record?.[keyField] || ''), record])
      .filter(([key]) => key));
    for (const [key, local] of localMap) {
      const remote = remoteMap.get(key);
      if (!remote) continue;
      const ignoreFields = entity === 'aiConfigs' && ignoreMissingLocalApiKey && !local?.apiKey && remote?.apiKey
        ? ['apiKey']
        : [];
      if (syncRecordSignature(local, ignoreFields) === syncRecordSignature(remote, ignoreFields)) continue;
      result.total += 1;
      result.byEntity[entity] += 1;
      result.keys[entity].push(key);
    }
  }
  return result;
}

/**
 * 按冲突主键过滤本地快照，保留云端版本。
 * @param {object} snapshot 本地同步快照
 * @param {{ keys?: Record<string, string[]> }} conflicts 冲突结果或主键集合
 * @returns {object} 过滤后的快照
 */
export function filterSyncSnapshot(snapshot = {}, conflicts = {}) {
  const keys = conflicts.keys || conflicts;
  const next = { ...snapshot };
  for (const [entity, keyField] of Object.entries(CONFLICT_ENTITY_KEYS)) {
    const keySet = new Set((keys[entity] || []).map(String));
    next[entity] = (snapshot[entity] || []).filter((record) => !keySet.has(String(record?.[keyField] || '')));
  }
  return next;
}

/**
 * 把本地冲突记录的时间戳推到现在，让 LWW 合并时保留本机版本。
 * @param {object} snapshot 本地同步快照
 * @param {{ keys?: Record<string, string[]> }} conflicts 冲突结果或主键集合
 * @param {string} [now=new Date().toISOString()] 目标时间戳
 * @returns {object} 更新后的快照副本
 */
export function bumpSyncSnapshot(snapshot = {}, conflicts = {}, now = new Date().toISOString()) {
  const keys = conflicts.keys || conflicts;
  const next = structuredClone(snapshot);
  for (const [entity, keyField] of Object.entries(CONFLICT_ENTITY_KEYS)) {
    const keySet = new Set((keys[entity] || []).map(String));
    for (const record of next[entity] || []) {
      if (keySet.has(String(record?.[keyField] || ''))) record.updatedAt = now;
    }
  }
  return next;
}

/**
 * 合并多次冲突检测结果（例如访客库与账号库分别对比云端）。
 * @param {...object} results 冲突结果
 * @returns {{ total: number, byEntity: Record<string, number>, keys: Record<string, string[]> }} 合并结果
 */
export function mergeSyncConflicts(...results) {
  const merged = {
    total: 0,
    byEntity: Object.fromEntries(Object.keys(CONFLICT_ENTITY_KEYS).map((entity) => [entity, 0])),
    keys: Object.fromEntries(Object.keys(CONFLICT_ENTITY_KEYS).map((entity) => [entity, []]))
  };
  for (const result of results) {
    if (!result) continue;
    for (const entity of Object.keys(CONFLICT_ENTITY_KEYS)) {
      const keySet = new Set(merged.keys[entity]);
      for (const key of result.keys?.[entity] || []) keySet.add(String(key));
      merged.keys[entity] = [...keySet];
    }
  }
  for (const entity of Object.keys(CONFLICT_ENTITY_KEYS)) {
    merged.byEntity[entity] = merged.keys[entity].length;
    merged.total += merged.byEntity[entity];
  }
  return merged;
}

/**
 * 只保留快照中命中冲突主键的记录。
 * @param {object} snapshot 本地同步快照
 * @param {{ keys?: Record<string, string[]> }} conflicts 冲突结果或主键集合
 * @returns {object} 仅包含冲突记录的快照
 */
export function pickSyncSnapshot(snapshot = {}, conflicts = {}) {
  const keys = conflicts.keys || conflicts;
  const next = { ...snapshot };
  for (const [entity, keyField] of Object.entries(CONFLICT_ENTITY_KEYS)) {
    const keySet = new Set((keys[entity] || []).map(String));
    next[entity] = (snapshot[entity] || []).filter((record) => keySet.has(String(record?.[keyField] || '')));
  }
  return next;
}

/**
 * 将快照内全部记录的时间戳推到指定时间，确保访客数据能进入增量上传。
 * @param {object} snapshot 本地同步快照
 * @param {string} [now=new Date().toISOString()] 目标时间戳
 * @returns {object} 更新后的快照副本
 */
export function bumpAllSyncRecords(snapshot = {}, now = new Date().toISOString()) {
  const keys = {};
  for (const [entity, keyField] of Object.entries(CONFLICT_ENTITY_KEYS)) {
    keys[entity] = (snapshot[entity] || []).map((record) => String(record?.[keyField] || '')).filter(Boolean);
  }
  return bumpSyncSnapshot(snapshot, keys, now);
}
