import { encodeSyncBatches } from './sync-batches.mjs';

/**
 * @fileoverview 浏览器本地持久化数据层、账号会话偏好管理与双向云同步客户端。
 * 零外部依赖；支持离线独立运行（纯浏览器 / Android APK）及登录账号后与云端服务器无感双向增量合并。
 */

import {
  computeOfflineStatisticalProposal,
  computeStrategyDiff,
  DEFAULT_STRATEGY_CONFIG,
  validateAndClampStrategyPatch
} from './offline-engine.js';

export const IDB_NAME = 'yijing_divination_local_v1';
export const IDB_VERSION = 1;
export const STORAGE_PREFS_KEY = 'yijing_storage_prefs_v1';

const POSITIVE_ONLY_TAGS = new Set([
  '用神准确', '应期准确', '细节精准',
  '体用准确', '外应吻合', '类象精准',
  '象辞切事', '时位精准'
]);
const DEFAULT_PREFS = {
  token: '',
  user: null,
  accountServer: '',
  accessPassToken: '',
  accessPassServer: '',
  lastSyncedAt: '',
  lastLocalSyncedAt: '',
  syncAiKeys: true,
  keyBackfillDone: false,
  aiConfigsSyncedAt: '',
  pendingSyncCount: 0
};

/**
 * 将明文 API Key 脱敏为掩码字符串，避免界面或未授权同步泄露密钥。
 * @param {string} key - 原始密钥。
 * @returns {string} 掩码字符串。
 */
export function maskLocalApiKey(key) {
  const raw = String(key || '').trim();
  if (!raw) return '';
  if (raw.length <= 8) return '*'.repeat(Math.max(4, raw.length));
  return `${raw.slice(0, 3)}****${raw.slice(-4)}`;
}

/**
 * 读取浏览器 localStorage 中保存的账号会话与同步偏好。
 * @returns {{token: string, user: object|null, lastSyncedAt: string, syncAiKeys: boolean, keyBackfillDone: boolean, aiConfigsSyncedAt: string, pendingSyncCount: number}} 偏好对象。
 */
export function loadStoragePrefs() {
  const raw = localStorage.getItem(STORAGE_PREFS_KEY);
  if (!raw) return { ...DEFAULT_PREFS };
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_PREFS };
  }
  return {
    token: String(parsed?.token || ''),
    user: parsed?.user || null,
    accountServer: String(parsed?.accountServer || ''),
    accessPassToken: String(parsed?.accessPassToken || ''),
    accessPassServer: String(parsed?.accessPassServer || ''),
    lastSyncedAt: String(parsed?.lastSyncedAt || ''),
    lastLocalSyncedAt: String(parsed?.lastLocalSyncedAt || ''),
    syncAiKeys: Boolean(parsed?.syncAiKeys),
    keyBackfillDone: Boolean(parsed?.keyBackfillDone),
    aiConfigsSyncedAt: String(parsed?.aiConfigsSyncedAt || ''),
    pendingSyncCount: Math.max(0, Number(parsed?.pendingSyncCount || 0))
  };
}

/**
 * 局部更新并持久化账号会话与同步偏好至 localStorage。
 * @param {object} patch - 待合并的字段补丁。
 * @returns {{token: string, user: object|null, lastSyncedAt: string, syncAiKeys: boolean, keyBackfillDone: boolean, aiConfigsSyncedAt: string, pendingSyncCount: number}} 更新后的完整偏好对象。
 */
export function saveStoragePrefs(patch) {
  const next = { ...loadStoragePrefs(), ...patch };
  localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(next));
  return next;
}

/**
 * 规范化预配置云端服务器基址（去掉尾部斜杠；空串代表当前站点同源）。
 * @param {string} rawUrl - 预配置服务器地址。
 * @returns {string} 规范化后的基址。
 */
export function normalizeServerUrl(rawUrl) {
  return String(rawUrl || '').trim().replace(/\/+$/, '');
}

/**
 * 生成稳定的客户端唯一标识符，用于多端同步时幂等去重 AI 对话记录。
 * @param {string} [prefix='uid'] - 标识符前缀。
 * @returns {string} 唯一标识串。
 */
export function makeClientUid(prefix = 'uid') {
  const buf = new Uint8Array(6);
  globalThis.crypto.getRandomValues(buf);
  const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${Date.now().toString(36)}-${hex}`;
}

/**
 * 将单次 IndexedDB IDBRequest 封装为标准 Promise。
 * @param {IDBRequest} req - IndexedDB 请求对象。
 * @returns {Promise<any>} 请求结果。
 */
function idbReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * 打开（并按需初始化）浏览器 IndexedDB 本地数据库 `yijing_divination_local_v1`。
 * @returns {Promise<IDBDatabase>} 打开的 IndexedDB 实例。
 */
function openLocalIdb(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('readings')) {
        const s = db.createObjectStore('readings', { keyPath: 'chartId' });
        s.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('verifications')) {
        db.createObjectStore('verifications', { keyPath: 'chartId' });
      }
      if (!db.objectStoreNames.contains('interpretations')) {
        const s = db.createObjectStore('interpretations', { keyPath: 'id', autoIncrement: true });
        s.createIndex('chartId', 'chartId', { unique: false });
      }
      if (!db.objectStoreNames.contains('strategies')) {
        db.createObjectStore('strategies', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('optimizations')) {
        db.createObjectStore('optimizations', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('aiConfigs')) {
        db.createObjectStore('aiConfigs', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * 创建基于原生 IndexedDB 的本地数据客户端，对外暴露与后端 REST API 对齐的完整异步数据操作接口。
 * @param {string} [serverUrl] 账号服务器根地址。
 * @param {string} [userId] 账号标识；未登录时使用原有访客库。
 * @returns {object} 本地数据客户端句柄。
 */
export function createLocalDataClient(serverUrl = '', userId = '') {
  const name = userId ? `${IDB_NAME}:${JSON.stringify([normalizeServerUrl(serverUrl), userId])}` : IDB_NAME;
  let dbPromise = null;

  const getDb = async () => {
    if (!dbPromise) {
      dbPromise = openLocalIdb(name).then(async (db) => {
        const existing = await idbReq(db.transaction('strategies', 'readonly').objectStore('strategies').getAll());
        if (!existing.length) {
          const now = new Date().toISOString();
          await idbReq(db.transaction('strategies', 'readwrite').objectStore('strategies').add({
            version: 1,
            name: '正统基线策略 v1',
            isActive: true,
            parentVersionId: null,
            config: structuredClone(DEFAULT_STRATEGY_CONFIG),
            changeSummary: '初始正统古法基线',
            rationale: '系统默认初始化基线，所有流派权重与解卦风格保持均衡正统口径。',
            evidenceChartIds: [],
            createdBy: 'system',
            createdAt: now,
            updatedAt: now
          }));
        }
        return db;
      });
    }
    return dbPromise;
  };

  const getAll = async (storeName) => {
    const db = await getDb();
    return idbReq(db.transaction(storeName, 'readonly').objectStore(storeName).getAll());
  };

  const getByKey = async (storeName, key) => {
    const db = await getDb();
    return idbReq(db.transaction(storeName, 'readonly').objectStore(storeName).get(key));
  };

  const putRecord = async (storeName, record) => {
    const db = await getDb();
    return idbReq(db.transaction(storeName, 'readwrite').objectStore(storeName).put(record));
  };

  const addRecord = async (storeName, record) => {
    const db = await getDb();
    return idbReq(db.transaction(storeName, 'readwrite').objectStore(storeName).add(record));
  };

  const formatAiConfig = (row, includeSecret = false) => {
    if (!row) return null;
    const rawKey = String(row.apiKey || '');
    return {
      id: Number(row.id),
      name: row.name,
      provider: row.provider,
      baseUrl: row.baseUrl || '',
      apiKey: includeSecret ? rawKey : maskLocalApiKey(rawKey),
      hasApiKey: Boolean(rawKey),
      model: row.model || '',
      contextWindow: Number(row.contextWindow || 1048576),
      reasoningEffort: row.reasoningEffort || 'auto',
      isActive: Boolean(row.isActive),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt || null
    };
  };

  const listStrategies = async () => {
    const rows = await getAll('strategies');
    return rows.sort((a, b) => Number(b.version) - Number(a.version));
  };

  const getActiveStrategy = async () => {
    const rows = await listStrategies();
    return rows.find((r) => r.isActive) || rows[0] || null;
  };

  const createStrategyVersion = async ({
    name,
    config,
    changeSummary = '',
    rationale = '',
    evidenceChartIds = [],
    createdBy = 'user',
    parentVersionId = null,
    activate = true
  }) => {
    const rows = await listStrategies();
    const active = rows.find((r) => r.isActive) || rows[0] || null;
    const nextVersion = rows.reduce((m, r) => Math.max(m, Number(r.version || 0)), 0) + 1;
    const now = new Date().toISOString();
    if (activate) {
      for (const r of rows) {
        if (r.isActive) await putRecord('strategies', { ...r, isActive: false, updatedAt: now });
      }
    }
    const id = await addRecord('strategies', {
      version: nextVersion,
      name: name || `策略演进 v${nextVersion}`,
      isActive: Boolean(activate),
      parentVersionId: parentVersionId ?? active?.id ?? null,
      config,
      changeSummary,
      rationale,
      evidenceChartIds: evidenceChartIds || [],
      createdBy,
      createdAt: now,
      updatedAt: now
    });
    return getByKey('strategies', id);
  };

  const activateStrategyVersion = async (id) => {
    const targetId = Number(id);
    const rows = await listStrategies();
    const target = rows.find((r) => Number(r.id) === targetId);
    if (!target) throw new Error(`未找到策略版本 ID: ${id}`);
    const now = new Date().toISOString();
    for (const r of rows) {
      const nextActive = Number(r.id) === targetId;
      if (Boolean(r.isActive) !== nextActive) {
        await putRecord('strategies', { ...r, isActive: nextActive, updatedAt: now });
      }
    }
    return getByKey('strategies', targetId);
  };

  const saveReading = async (chart, strategyVersionId) => {
    const activeStrat = await getActiveStrategy();
    const now = new Date().toISOString();
    const existing = await getByKey('readings', chart.chartId);
    const mode = chart.mode || 'liuyao';
    const record = {
      chartId: chart.chartId,
      createdAt: chart.createdAt || existing?.createdAt || now,
      updatedAt: now,
      deletedAt: null,
      mode,
      method: chart.method || chart.casting?.method || '',
      question: String(chart.question || '').trim(),
      categoryId: chart.category?.id || 'general',
      categoryName: chart.category?.name || '综合占问',
      benName: chart.hexagrams?.ben?.fullName || chart.hexagrams?.ben?.name || '',
      bianName: chart.hexagrams?.bian?.fullName || chart.hexagrams?.bian?.name || '',
      ruleSummary: chart[mode]?.diagnosis?.summary || chart.ruleSummary || '',
      strategyVersionId: strategyVersionId ?? chart.strategy?.id ?? activeStrat?.id ?? 1,
      chart
    };
    await putRecord('readings', record);
    return record;
  };

  const listInterpretations = async (chartId) => {
    const db = await getDb();
    const rows = await idbReq(db.transaction('interpretations', 'readonly').objectStore('interpretations').index('chartId').getAll(chartId));
    return rows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || Number(a.id) - Number(b.id));
  };

  const saveInterpretation = async ({
    chartId,
    role,
    content,
    providerName = '',
    model = '',
    strategyVersionId = null,
    clientUid
  }) => {
    const now = new Date().toISOString();
    const record = {
      chartId,
      role,
      content,
      providerName,
      model,
      strategyVersionId,
      clientUid: clientUid || makeClientUid('interp'),
      createdAt: now
    };
    const id = await addRecord('interpretations', record);
    return { ...record, id };
  };

  const upsertVerification = async (chartId, payload = {}) => {
    const existing = await getByKey('verifications', chartId);
    const now = new Date().toISOString();
    const score = payload.accuracyScore === null || payload.accuracyScore === undefined || payload.accuracyScore === ''
      ? null
      : Math.min(5, Math.max(1, Math.round(Number(payload.accuracyScore))));
    const record = {
      chartId,
      outcome: ['pending', 'accurate', 'partial', 'inaccurate'].includes(payload.outcome) ? payload.outcome : 'pending',
      accuracyScore: Number.isFinite(score) ? score : null,
      timingMatch: ['early', 'exact', 'late', 'missed', 'na'].includes(payload.timingMatch) ? payload.timingMatch : 'na',
      actualEvent: String(payload.actualEvent || '').trim(),
      feedbackTags: Array.isArray(payload.feedbackTags) ? [...new Set(payload.feedbackTags.map((t) => String(t || '').trim()).filter(Boolean))] : [],
      userNotes: String(payload.userNotes || '').trim(),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      deletedAt: null
    };
    await putRecord('verifications', record);
    const reading = await getByKey('readings', chartId);
    if (reading && !reading.deletedAt) {
      await putRecord('readings', { ...reading, updatedAt: now });
    }
    return record;
  };

  const listReadings = async ({ mode = '', category = '', outcome = '', search = '', limit = 100, offset = 0 } = {}) => {
    const [readings, verifications, interpretations, strategies] = await Promise.all([
      getAll('readings'),
      getAll('verifications'),
      getAll('interpretations'),
      getAll('strategies')
    ]);
    const vMap = new Map(verifications.filter((v) => !v.deletedAt).map((v) => [v.chartId, v]));
    const sMap = new Map(strategies.map((s) => [Number(s.id), s]));
    const aiCounts = new Map();
    for (const it of interpretations) {
      if (it.role === 'assistant') aiCounts.set(it.chartId, (aiCounts.get(it.chartId) || 0) + 1);
    }

    const kw = String(search || '').trim().toLowerCase();
    const filtered = readings
      .filter((r) => !r.deletedAt)
      .filter((r) => !mode || r.mode === mode)
      .filter((r) => !category || r.categoryId === category)
      .filter((r) => {
        if (!outcome) return true;
        const vOut = vMap.get(r.chartId)?.outcome || 'pending';
        return vOut === outcome;
      })
      .filter((r) => {
        if (!kw) return true;
        const v = vMap.get(r.chartId);
        const hay = `${r.chartId} ${r.question} ${r.benName} ${r.bianName} ${r.categoryName} ${r.ruleSummary} ${v?.actualEvent || ''} ${v?.userNotes || ''}`.toLowerCase();
        return hay.includes(kw);
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    const slice = filtered.slice(offset, offset + limit).map((r) => {
      const strat = sMap.get(Number(r.strategyVersionId));
      const aiCount = aiCounts.get(r.chartId) || 0;
      return {
        chartId: r.chartId,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        mode: r.mode,
        method: r.method,
        question: r.question,
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        benName: r.benName,
        bianName: r.bianName,
        ruleSummary: r.ruleSummary,
        strategyVersionId: r.strategyVersionId ?? null,
        strategyVersion: strat?.version ?? 1,
        strategyName: strat?.name || '正统基线策略 v1',
        interpretationCount: aiCount,
        hasAiInterpretation: aiCount > 0,
        verification: vMap.get(r.chartId) || null
      };
    });
    return { items: slice, total: filtered.length };
  };

  const getReading = async (chartId) => {
    const r = await getByKey('readings', chartId);
    if (!r || r.deletedAt) return null;
    const [verification, interpretations, strategies] = await Promise.all([
      getByKey('verifications', chartId),
      listInterpretations(chartId),
      getAll('strategies')
    ]);
    const strat = strategies.find((s) => Number(s.id) === Number(r.strategyVersionId)) || null;
    return {
      reading: {
        chartId: r.chartId, createdAt: r.createdAt, mode: r.mode, method: r.method, question: r.question,
        categoryId: r.categoryId, categoryName: r.categoryName, benName: r.benName, bianName: r.bianName,
        ruleSummary: r.ruleSummary, strategyVersionId: r.strategyVersionId
      },
      chart: r.chart,
      verification: verification && !verification.deletedAt ? verification : null,
      interpretations,
      strategyVersion: strat,
      strategy: strat
    };
  };

  const deleteReading = async (chartId) => {
    const r = await getByKey('readings', chartId);
    if (!r) return { deleted: false, chartId };
    const now = new Date().toISOString();
    await putRecord('readings', { ...r, deletedAt: now, updatedAt: now });
    const v = await getByKey('verifications', chartId);
    if (v) await putRecord('verifications', { ...v, deletedAt: now, updatedAt: now });
    return { deleted: true, chartId };
  };

  const importReadings = async (items) => {
    let imported = 0;
    let skipped = 0;
    for (const item of items) {
      const chart = item?.chart?.chartId ? item.chart : (item?.chartId && item?.hexagrams ? item : null);
      if (!chart) {
        skipped += 1;
        continue;
      }
      await saveReading(chart, item.strategyVersionId ?? chart.strategy?.id);
      if (item.verification && typeof item.verification === 'object') {
        await upsertVerification(chart.chartId, item.verification);
      }
      imported += 1;
    }
    return { imported, skipped, total: items.length };
  };

  const getAnalytics = async () => {
    const [readings, verifications, strategies] = await Promise.all([
      getAll('readings'),
      getAll('verifications'),
      getAll('strategies')
    ]);
    const liveReadings = readings.filter((r) => !r.deletedAt);
    const vMap = new Map(verifications.filter((v) => !v.deletedAt).map((v) => [v.chartId, v]));
    const sMap = new Map(strategies.map((s) => [Number(s.id), s]));

    const makeB = () => ({ total: 0, verified: 0, accurate: 0, partial: 0, inaccurate: 0, scoreSum: 0, scoreCount: 0 });
    const fin = (b) => ({
      total: b.total, verified: b.verified, accurate: b.accurate, partial: b.partial, inaccurate: b.inaccurate,
      accuracyRate: b.verified > 0 ? Math.round(((b.accurate + b.partial * 0.5) / b.verified) * 10000) / 10000 : 0,
      averageScore: b.scoreCount > 0 ? Math.round((b.scoreSum / b.scoreCount) * 100) / 100 : null
    });

    const overall = makeB();
    const outcomeDistribution = { accurate: 0, partial: 0, inaccurate: 0, pending: 0 };
    const timingDistribution = { early: 0, exact: 0, late: 0, missed: 0, na: 0 };
    const modeMap = new Map([['liuyao', makeB()], ['meihua', makeB()], ['zhouyi', makeB()]]);
    const catMap = new Map();
    const stratMap = new Map();
    const tagCountMap = {};
    const recentVerifiedCases = [];

    for (const r of liveReadings) {
      const v = vMap.get(r.chartId);
      const outcome = v?.outcome || 'pending';
      const isVer = outcome === 'accurate' || outcome === 'partial' || outcome === 'inaccurate';
      const score = v?.accuracyScore ?? null;
      const timing = v?.timingMatch || 'na';
      const tags = Array.isArray(v?.feedbackTags) ? v.feedbackTags : [];

      overall.total += 1;
      outcomeDistribution[outcome] = (outcomeDistribution[outcome] || 0) + 1;
      const rec = (b) => {
        b.total += 1;
        if (isVer) { b.verified += 1; b[outcome] += 1; }
        if (score !== null) { b.scoreSum += score; b.scoreCount += 1; }
      };
      if (isVer) { overall.verified += 1; overall[outcome] += 1; }
      if (score !== null) { overall.scoreSum += score; overall.scoreCount += 1; }

      if (!modeMap.has(r.mode)) modeMap.set(r.mode, makeB());
      rec(modeMap.get(r.mode));

      if (!catMap.has(r.categoryId)) {
        catMap.set(r.categoryId, { categoryId: r.categoryId, categoryName: r.categoryName, bucket: makeB(), modeBuckets: new Map() });
      }
      const ce = catMap.get(r.categoryId);
      rec(ce.bucket);
      if (!ce.modeBuckets.has(r.mode)) ce.modeBuckets.set(r.mode, makeB());
      rec(ce.modeBuckets.get(r.mode));

      const sid = Number(r.strategyVersionId || 1);
      const sObj = sMap.get(sid);
      if (!stratMap.has(sid)) stratMap.set(sid, { strategyVersionId: sid, version: sObj?.version ?? 1, name: sObj?.name || '基线策略', bucket: makeB() });
      rec(stratMap.get(sid).bucket);

      if (v) {
        timingDistribution[timing] = (timingDistribution[timing] || 0) + 1;
        tags.forEach((t) => { tagCountMap[t] = (tagCountMap[t] || 0) + 1; });
        if ((isVer || tags.length || v.userNotes || v.actualEvent) && recentVerifiedCases.length < 30) {
          recentVerifiedCases.push({
            chartId: r.chartId, createdAt: r.createdAt, updatedAt: v.updatedAt || r.createdAt,
            mode: r.mode, method: r.method, question: r.question, categoryId: r.categoryId, categoryName: r.categoryName,
            benName: r.benName, bianName: r.bianName, outcome, accuracyScore: score, timingMatch: timing,
            actualEvent: v.actualEvent || '', feedbackTags: tags, userNotes: v.userNotes || ''
          });
        }
      }
    }

    const feedbackTagCounts = Object.entries(tagCountMap).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
    const hasSignal = outcomeDistribution.inaccurate + outcomeDistribution.partial > 0
      || timingDistribution.early + timingDistribution.late > 0
      || feedbackTagCounts.some((t) => !POSITIVE_ONLY_TAGS.has(t.tag));
    const overallFin = fin(overall);

    return {
      totalReadings: overall.total,
      verifiedCount: overall.verified,
      pendingCount: overall.total - overall.verified,
      accuracyRate: overallFin.accuracyRate,
      averageScore: overallFin.averageScore,
      outcomeDistribution,
      byMode: [...modeMap.entries()].map(([mode, b]) => ({ mode, ...fin(b) })),
      byCategory: [...catMap.values()].map((c) => {
        const byMode = {};
        for (const [m, mb] of c.modeBuckets.entries()) byMode[m] = fin(mb);
        return { categoryId: c.categoryId, categoryName: c.categoryName, ...fin(c.bucket), byMode };
      }),
      timingDistribution,
      feedbackTagCounts,
      tagCountMap,
      byStrategyVersion: [...stratMap.values()].map((s) => ({ strategyVersionId: s.strategyVersionId, version: s.version, name: s.name, ...fin(s.bucket) })),
      recentVerifiedCases,
      suggestOptimize: recentVerifiedCases.length >= 2 && hasSignal
    };
  };

  const listAiConfigs = async ({ includeSecret = false } = {}) => {
    const rows = (await getAll('aiConfigs')).filter((r) => !r.deletedAt);
    return rows.sort((a, b) => Number(b.isActive) - Number(a.isActive) || Number(b.id) - Number(a.id)).map((r) => formatAiConfig(r, includeSecret));
  };

  const getActiveAiConfig = async ({ includeSecret = false } = {}) => {
    const rows = (await getAll('aiConfigs')).filter((r) => !r.deletedAt);
    const active = rows.find((r) => r.isActive);
    return active ? formatAiConfig(active, includeSecret) : null;
  };

  const getAiConfigById = async (id, { includeSecret = false } = {}) => {
    const row = await getByKey('aiConfigs', Number(id));
    return row && !row.deletedAt ? formatAiConfig(row, includeSecret) : null;
  };

  const upsertAiConfig = async (payload) => {
    const rows = await getAll('aiConfigs');
    const now = new Date().toISOString();
    const existing = payload.id
      ? rows.find((r) => Number(r.id) === Number(payload.id))
      : rows.find((r) => r.name === payload.name && !r.deletedAt);
    const rawKey = String(payload.apiKey || '').trim();
    const keepOldKey = (!rawKey || rawKey.includes('****')) && existing;
    const finalKey = keepOldKey ? (existing.apiKey || '') : rawKey;
    const isActive = Boolean(payload.isActive);

    if (isActive) {
      for (const r of rows) {
        if (r.isActive && (!existing || Number(r.id) !== Number(existing.id))) {
          await putRecord('aiConfigs', { ...r, isActive: false, updatedAt: now });
        }
      }
    }

    const record = {
      ...(existing ? { id: existing.id } : {}),
      name: String(payload.name || '').trim(),
      provider: String(payload.provider || 'custom').trim(),
      baseUrl: String(payload.baseUrl || '').trim(),
      apiKey: finalKey,
      model: String(payload.model || '').trim(),
      contextWindow: Number(payload.contextWindow || 1048576),
      reasoningEffort: payload.reasoningEffort || 'auto',
      isActive,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      deletedAt: null
    };
    const savedId = existing ? await putRecord('aiConfigs', record) : await addRecord('aiConfigs', record);
    return formatAiConfig(await getByKey('aiConfigs', savedId), false);
  };

  const activateAiConfig = async (id) => {
    const targetId = Number(id);
    const rows = await getAll('aiConfigs');
    const now = new Date().toISOString();
    for (const r of rows) {
      if (r.deletedAt) continue;
      const next = Number(r.id) === targetId;
      if (Boolean(r.isActive) !== next) await putRecord('aiConfigs', { ...r, isActive: next, updatedAt: now });
    }
    return getAiConfigById(targetId, { includeSecret: false });
  };

  const deleteAiConfig = async (id) => {
    const row = await getByKey('aiConfigs', Number(id));
    if (!row) return { deleted: false };
    const now = new Date().toISOString();
    await putRecord('aiConfigs', { ...row, isActive: false, deletedAt: now, updatedAt: now });
    return { deleted: true };
  };

  const queryOptimizations = async ({ search = '', status = '', analyzerMode = '' } = {}) => {
    const all = (await getAll('optimizations')).sort((a, b) => Number(b.id) - Number(a.id));
    const statusCounts = { all: all.length, proposed: 0, applied: 0, rolled_back: 0, rejected: 0 };
    for (const r of all) {
      if (r.status in statusCounts) statusCounts[r.status] += 1;
    }
    const cleanStatus = String(status || '').trim();
    const cleanMode = String(analyzerMode || '').trim();
    const rawSearch = String(search || '').trim();
    const kw = rawSearch.toLowerCase();
    const idMatch = rawSearch.match(/^#?(\d+)$/);

    const items = all.filter((run) => {
      if (cleanStatus && run.status !== cleanStatus) return false;
      if (cleanMode && run.analyzerMode !== cleanMode) return false;
      if (kw) {
        if (idMatch && Number(run.id) === Number(idMatch[1])) return true;
        const hay = `${run.id} ${run.diagnosisMarkdown || ''} ${run.rationale || ''} ${run.metrics?.changeSummary || ''} ${JSON.stringify(run.diff || [])} ${(run.evidenceChartIds || []).join(' ')}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    return { items, total: items.length, statusCounts };
  };

  const listOptimizations = async (filters) => {
    const res = await queryOptimizations(filters);
    return res.items;
  };

  const updateCurrentStrategy = async ({
    patch,
    config,
    name = '',
    changeSummary = '',
    rationale = '',
    recordProposal = false
  } = {}) => {
    const current = await getActiveStrategy();
    const validated = validateAndClampStrategyPatch(current?.config || DEFAULT_STRATEGY_CONFIG, patch || config || {});
    const diff = computeStrategyDiff(current?.config || DEFAULT_STRATEGY_CONFIG, validated.config);
    if (!diff.length) {
      return {
        strategy: current,
        run: null,
        diff,
        warnings: validated.warnings,
        clampedFields: validated.clampedFields,
        unchanged: true,
        versions: await listStrategies()
      };
    }
    const versionsBefore = await listStrategies();
    const nextVer = versionsBefore.reduce((m, s) => Math.max(m, Number(s.version || 0)), 0) + 1;
    const summaryText = String(changeSummary || '').trim() || `手动微调 ${diff.length} 项策略参数`;
    const rationaleText = String(rationale || '').trim() || '用户自主手动微调策略参数（离线本地生效）。';
    const created = await createStrategyVersion({
      name: String(name || '').trim() || `手工微调策略 v${nextVer}`,
      config: validated.config,
      changeSummary: summaryText,
      rationale: rationaleText,
      evidenceChartIds: [],
      createdBy: 'user-manual',
      parentVersionId: current?.id ?? null,
      activate: true
    });
    let run = null;
    if (recordProposal) {
      const now = new Date().toISOString();
      const runId = await addRecord('optimizations', {
        triggerType: 'manual_tune',
        analyzerMode: 'manual',
        sampleCount: 0,
        metrics: { changeSummary: summaryText, customName: created.name, warnings: validated.warnings },
        diagnosisMarkdown: `## 个人手动策略微调（v${current?.version || 1} → v${created.version}）\n\n- **变更项数**：${diff.length} 项\n- **调整说明**：${rationaleText}`,
        proposedConfig: validated.config,
        diff,
        rationale: rationaleText,
        evidenceChartIds: [],
        appliedStrategyId: created.id,
        status: 'applied',
        createdAt: now,
        resolvedAt: now
      });
      run = await getByKey('optimizations', runId);
    }
    return {
      strategy: created,
      run,
      diff,
      warnings: validated.warnings,
      clampedFields: validated.clampedFields,
      unchanged: false,
      versions: await listStrategies()
    };
  };

  const createManualLocalProposal = async ({
    patch,
    config,
    name = '',
    changeSummary = '',
    rationale = '',
    apply = false
  } = {}) => {
    const current = await getActiveStrategy();
    const validated = validateAndClampStrategyPatch(current?.config || DEFAULT_STRATEGY_CONFIG, patch || config || {});
    const diff = computeStrategyDiff(current?.config || DEFAULT_STRATEGY_CONFIG, validated.config);
    if (!diff.length) {
      return {
        ok: false,
        unchanged: true,
        message: '所调整参数与当前生效策略一致，未产生实质变更。',
        run: null,
        appliedStrategy: null,
        diff: [],
        warnings: validated.warnings,
        clampedFields: validated.clampedFields
      };
    }
    const now = new Date().toISOString();
    const customName = String(name || '').trim().slice(0, 80);
    const summaryText = String(changeSummary || '').trim() || `手动微调 ${diff.length} 项策略参数`;
    const rationaleText = String(rationale || '').trim() || '用户自主手动微调策略参数（无需验卦结果）。';
    const runId = await addRecord('optimizations', {
      triggerType: 'manual_tune',
      analyzerMode: 'manual',
      sampleCount: 0,
      metrics: { changeSummary: summaryText, customName: customName || null, warnings: validated.warnings },
      diagnosisMarkdown: `## 个人手动策略微调提案（基线：v${current?.version || 1}）\n\n- **调整方式**：用户手动微调（独立于验卦结果）\n- **变更项数**：${diff.length} 项\n- **调整说明**：${rationaleText}`,
      proposedConfig: validated.config,
      diff,
      rationale: rationaleText,
      evidenceChartIds: [],
      appliedStrategyId: null,
      status: 'proposed',
      createdAt: now,
      resolvedAt: null
    });
    if (apply) {
      const applied = await applyLocalOptimization(runId);
      return {
        ok: true,
        unchanged: false,
        run: applied.run,
        appliedStrategy: applied.appliedStrategy,
        diff,
        warnings: validated.warnings,
        clampedFields: validated.clampedFields
      };
    }
    return {
      ok: true,
      unchanged: false,
      run: await getByKey('optimizations', runId),
      appliedStrategy: null,
      diff,
      warnings: validated.warnings,
      clampedFields: validated.clampedFields
    };
  };

  const runLocalOptimization = async ({ apply = false, focusNote = '' } = {}) => {
    const [currentStrategy, analytics] = await Promise.all([getActiveStrategy(), getAnalytics()]);
    const cases = analytics.recentVerifiedCases || [];
    if (!cases.length) {
      return { ok: false, needsFeedback: true, message: '尚无已验卦记录，请先在「卦簿与验卦」记录至少 1 条验卦反馈，或直接切换至「手动微调」自主调参。' };
    }
    const proposal = computeOfflineStatisticalProposal(currentStrategy, analytics, cases);
    const now = new Date().toISOString();
    let appliedStrategy = null;
    if (apply && proposal.diff.length > 0) {
      appliedStrategy = await createStrategyVersion({
        name: `离线统计校准 v${(currentStrategy?.version || 1) + 1}`,
        config: proposal.proposedConfig,
        changeSummary: proposal.changeSummary,
        rationale: focusNote ? `${proposal.rationale}（关注：${focusNote}）` : proposal.rationale,
        evidenceChartIds: proposal.evidenceChartIds,
        createdBy: 'statistical-offline',
        parentVersionId: currentStrategy?.id ?? null,
        activate: true
      });
    }
    const runId = await addRecord('optimizations', {
      triggerType: 'manual',
      analyzerMode: 'statistical',
      sampleCount: cases.length,
      metrics: { warnings: proposal.warnings, changeSummary: proposal.changeSummary },
      diagnosisMarkdown: proposal.diagnosisMarkdown,
      proposedConfig: proposal.proposedConfig,
      diff: proposal.diff,
      rationale: proposal.rationale,
      evidenceChartIds: proposal.evidenceChartIds,
      appliedStrategyId: appliedStrategy?.id ?? null,
      status: appliedStrategy ? 'applied' : 'proposed',
      createdAt: now,
      resolvedAt: appliedStrategy ? now : null
    });
    const run = await getByKey('optimizations', runId);
    return { ok: true, run, appliedStrategy };
  };

  const applyLocalOptimization = async (runId) => {
    const run = await getByKey('optimizations', Number(runId));
    if (!run) throw new Error(`未找到优化提案 #${runId}`);
    if (run.status === 'rolled_back') throw new Error('该提案已撤回，请重新生成提案');
    if (run.status === 'rejected') throw new Error('该提案已驳回，无法采纳');
    if (run.status === 'applied' && run.appliedStrategyId) {
      return { ok: true, run, appliedStrategy: await getByKey('strategies', Number(run.appliedStrategyId)) };
    }
    const current = await getActiveStrategy();
    const isManual = run.analyzerMode === 'manual';
    const customName = String(run.metrics?.customName || '').trim();
    const strat = await createStrategyVersion({
      name: customName || `${isManual ? '手动微调策略' : '离线采纳策略'} v${(current?.version || 1) + 1}`,
      config: run.proposedConfig,
      changeSummary: run.metrics?.changeSummary || `采纳优化提案 #${run.id}`,
      rationale: run.rationale,
      evidenceChartIds: run.evidenceChartIds,
      createdBy: isManual ? 'user-manual' : 'statistical-offline',
      parentVersionId: current?.id ?? null,
      activate: true
    });
    const updatedRun = { ...run, status: 'applied', appliedStrategyId: strat.id, resolvedAt: new Date().toISOString() };
    await putRecord('optimizations', updatedRun);
    return { ok: true, run: updatedRun, appliedStrategy: strat, strategy: strat };
  };

  const rollbackLocalOptimization = async (runId) => {
    const run = await getByKey('optimizations', Number(runId));
    if (!run) throw new Error(`未找到优化提案 #${runId}`);
    if (run.status === 'rolled_back') {
      return { ok: true, run, changed: false, activeStrategy: await getActiveStrategy(), versions: await listStrategies() };
    }
    if (run.status !== 'applied') {
      throw new Error('仅已采纳生效的提案可以撤回');
    }
    const active = await getActiveStrategy();
    const applied = run.appliedStrategyId ? await getByKey('strategies', Number(run.appliedStrategyId)) : null;
    const previous = applied?.parentVersionId ? await getByKey('strategies', Number(applied.parentVersionId)) : null;
    if (!applied || !previous || Number(active?.id) !== Number(applied.id)) {
      const err = new Error(`当前已切换为策略 v${active?.version ?? '?'}，不再是提案 #${run.id} 生效的 v${applied?.version ?? '?'}；请前往「策略版本」确认或手动回滚`);
      err.status = 409;
      throw err;
    }
    const restored = await activateStrategyVersion(previous.id);
    const updatedRun = { ...run, status: 'rolled_back', resolvedAt: new Date().toISOString() };
    await putRecord('optimizations', updatedRun);
    return { ok: true, run: updatedRun, changed: true, activeStrategy: restored, restoredStrategy: restored, versions: await listStrategies() };
  };

  const rejectLocalOptimization = async (runId) => {
    const run = await getByKey('optimizations', Number(runId));
    if (!run) throw new Error(`未找到优化提案 #${runId}`);
    if (run.status === 'rolled_back') throw new Error('该提案已撤回，无法驳回');
    if (run.status === 'applied') throw new Error('该提案已采纳生效，请使用撤回功能');
    await putRecord('optimizations', { ...run, status: 'rejected', resolvedAt: new Date().toISOString() });
    return { ok: true };
  };

  const exportAllForSync = async ({ since = '', aiConfigsSince = since, fullAiConfigs = false } = {}) => {
    const [readings, verifications, interpretations, strategies, aiConfigs] = await Promise.all([
      getAll('readings'),
      getAll('verifications'),
      getAll('interpretations'),
      getAll('strategies'),
      getAll('aiConfigs')
    ]);
    const stratVerById = new Map(strategies.map((s) => [Number(s.id), Number(s.version || 1)]));
    const isAfter = (ts) => !since || !ts || String(ts) > String(since);
    const isAfterConfig = (ts) => !aiConfigsSince || !ts || String(ts) > String(aiConfigsSince);
    return {
      readings: readings.filter((r) => isAfter(r.updatedAt || r.createdAt)).map((r) => ({
        chartId: r.chartId,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt || r.createdAt,
        deletedAt: r.deletedAt || null,
        mode: r.mode,
        method: r.method,
        question: r.question,
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        benName: r.benName,
        bianName: r.bianName,
        ruleSummary: r.ruleSummary,
        strategyVersion: stratVerById.get(Number(r.strategyVersionId)) ?? 1,
        chart: r.chart
      })),
      verifications: verifications.filter((v) => isAfter(v.updatedAt || v.createdAt)),
      interpretations: interpretations.filter((it) => isAfter(it.createdAt)).map((it) => ({
        chartId: it.chartId,
        role: it.role,
        content: it.content,
        providerName: it.providerName || '',
        model: it.model || '',
        strategyVersion: stratVerById.get(Number(it.strategyVersionId)) ?? 1,
        clientUid: it.clientUid || makeClientUid('interp'),
        createdAt: it.createdAt
      })),
      strategies: strategies.filter((s) => Number(s.version) > 1 && isAfter(s.updatedAt || s.createdAt)),
      // 首次/升级补全时全量导出 Key；之后按增量导出
      aiConfigs: (fullAiConfigs || !aiConfigsSince ? aiConfigs : aiConfigs.filter((c) => isAfterConfig(c.updatedAt || c.createdAt))).map((c) => {
        const entry = {
          name: c.name,
          provider: c.provider,
          baseUrl: c.baseUrl || '',
          model: c.model || '',
          contextWindow: Number(c.contextWindow || 1048576),
          reasoningEffort: c.reasoningEffort || 'auto',
          isActive: Boolean(c.isActive),
          createdAt: c.createdAt,
          updatedAt: c.updatedAt || c.createdAt,
          deletedAt: c.deletedAt || null,
          apiKey: c.deletedAt ? '' : (c.apiKey || '')
        };
        return entry;
      })
    };
  };

  const applyRemoteSyncChanges = async (changes = {}, { strategyDeployment = null, persistApiKeys = true, forceKeys = null, activateFirstAiConfig = false, skipDeletedAiConfigs = false } = {}) => {
    const forced = (entity, key) => Array.isArray(forceKeys?.[entity]) && forceKeys[entity].map(String).includes(String(key));
    let pulled = 0;

    // 先合并策略以便按版本号映射本地 strategyVersionId
    const existingStrats = await getAll('strategies');
    const stratByVer = new Map(existingStrats.map((s) => [Number(s.version), s]));
    const incomingStrats = Array.isArray(changes.strategies) ? changes.strategies : [];
    for (const st of incomingStrats) {
      const ver = Number(st.version);
      if (!ver || stratByVer.has(ver)) continue;
      const cfg = st.config || (st.config_json ? JSON.parse(st.config_json) : DEFAULT_STRATEGY_CONFIG);
      const id = await addRecord('strategies', {
        version: ver,
        name: st.name || `策略 v${ver}`,
        isActive: false,
        parentVersionId: st.parentVersionId ?? st.parent_version_id ?? null,
        config: cfg,
        changeSummary: st.changeSummary || st.change_summary || '',
        rationale: st.rationale || '',
        evidenceChartIds: Array.isArray(st.evidenceChartIds) ? st.evidenceChartIds : [],
        createdBy: st.createdBy || st.created_by || 'sync',
        createdAt: st.createdAt || st.created_at || new Date().toISOString(),
        updatedAt: st.updatedAt || st.updated_at || new Date().toISOString()
      });
      stratByVer.set(ver, { id, version: ver });
      pulled += 1;
    }

    const clearedIds = new Set();
    if (strategyDeployment) {
      const { revision, strategy } = strategyDeployment;
      if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(strategy?.version) || !strategy.config) {
        throw new Error('云端策略下发回执无效');
      }
      const db = await getDb();
      const tx = db.transaction(['meta', 'strategies'], 'readwrite');
      const done = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      const meta = tx.objectStore('meta');
      const store = tx.objectStore('strategies');
      const [prior, versions] = await Promise.all([idbReq(meta.get('deployment')), idbReq(store.getAll())]);
      if (!prior || prior.revision < revision) {
        const target = versions.find(v => v.version === strategy.version);
        for (const v of versions) if (v.isActive && v.id !== target?.id) store.put({ ...v, isActive: false });
        const { id: remoteId, parentVersionId, ...fields } = strategy;
        const local = { ...fields, isActive: true, parentVersionId: target?.parentVersionId ?? null };
        const id = await idbReq(target ? store.put({ ...local, id: target.id }) : store.add(local));
        stratByVer.set(strategy.version, { ...local, id });
        meta.put({ key: 'deployment', revision });
        pulled++;
      }
      await done;
    }

    const incomingReadings = Array.isArray(changes.readings) ? changes.readings : [];
    for (const r of incomingReadings) {
      const chartId = r.chartId || r.chart_id;
      if (!chartId) continue;
      if (r.cleared === true && r.deletedAt) {
        const db = await getDb();
        const tx = db.transaction(['readings', 'verifications', 'interpretations'], 'readwrite');
        const done = new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
        tx.objectStore('readings').delete(chartId);
        tx.objectStore('verifications').delete(chartId);
        const cursor = tx.objectStore('interpretations').index('chartId').openCursor(chartId);
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (item) { item.delete(); item.continue(); }
        };
        await done;
        clearedIds.add(chartId);
        pulled++;
        continue;
      }
      const local = await getByKey('readings', chartId);
      const rUpd = r.updatedAt || r.updated_at || r.createdAt || r.created_at || '';
      const lUpd = local?.updatedAt || local?.createdAt || '';
      if (!local || forced('readings', chartId) || String(rUpd) >= String(lUpd)) {
        const chartObj = r.chart || (r.chart_json ? JSON.parse(r.chart_json) : local?.chart);
        const mappedStratId = (r.strategyVersion && stratByVer.get(Number(r.strategyVersion))?.id)
          ?? r.strategyVersionId ?? r.strategy_version_id ?? local?.strategyVersionId ?? 1;
        await putRecord('readings', {
          chartId,
          createdAt: r.createdAt || r.created_at || local?.createdAt || new Date().toISOString(),
          updatedAt: rUpd || new Date().toISOString(),
          deletedAt: r.deletedAt ?? r.deleted_at ?? null,
          mode: r.mode || chartObj?.mode || 'liuyao',
          method: r.method || '',
          question: r.question || '',
          categoryId: r.categoryId || r.category_id || 'general',
          categoryName: r.categoryName || r.category_name || '综合占问',
          benName: r.benName || r.ben_name || '',
          bianName: r.bianName || r.bian_name || '',
          ruleSummary: r.ruleSummary || r.rule_summary || '',
          strategyVersionId: mappedStratId,
          chart: chartObj
        });
        pulled += 1;
      }
    }

    const incomingVers = Array.isArray(changes.verifications) ? changes.verifications : [];
    for (const v of incomingVers) {
      const chartId = v.chartId || v.chart_id;
      if (!chartId || clearedIds.has(chartId)) continue;
      const local = await getByKey('verifications', chartId);
      const rUpd = v.updatedAt || v.updated_at || '';
      const lUpd = local?.updatedAt || '';
      if (!local || forced('verifications', chartId) || String(rUpd) >= String(lUpd)) {
        await putRecord('verifications', {
          chartId,
          outcome: v.outcome || 'pending',
          accuracyScore: v.accuracyScore ?? v.accuracy_score ?? null,
          timingMatch: v.timingMatch || v.timing_match || 'na',
          actualEvent: v.actualEvent ?? v.actual_event ?? '',
          feedbackTags: Array.isArray(v.feedbackTags) ? v.feedbackTags : (v.feedback_tags_json ? JSON.parse(v.feedback_tags_json) : []),
          userNotes: v.userNotes ?? v.user_notes ?? '',
          createdAt: v.createdAt || v.created_at || local?.createdAt || new Date().toISOString(),
          updatedAt: rUpd || new Date().toISOString(),
          deletedAt: v.deletedAt ?? v.deleted_at ?? null
        });
        pulled += 1;
      }
    }

    const existingInterps = await getAll('interpretations');
    const interpKey = (it) => `${it.chartId}|${it.role}|${it.createdAt}`;
    const seenKeys = new Set();
    for (const it of existingInterps) {
      if (it.clientUid) seenKeys.add(it.clientUid);
      seenKeys.add(interpKey(it));
    }
    const incomingInterps = Array.isArray(changes.interpretations) ? changes.interpretations : [];
    for (const it of incomingInterps) {
      const chartId = it.chartId || it.chart_id;
      const createdAt = it.createdAt || it.created_at || '';
      const uid = it.clientUid || it.client_uid || `${chartId}|${it.role}|${createdAt}`;
      if (!chartId || clearedIds.has(chartId) || seenKeys.has(uid) || seenKeys.has(`${chartId}|${it.role}|${createdAt}`)) continue;
      seenKeys.add(uid);
      seenKeys.add(`${chartId}|${it.role}|${createdAt}`);
      await addRecord('interpretations', {
        chartId,
        role: it.role,
        content: it.content,
        providerName: it.providerName || it.provider_name || '',
        model: it.model || '',
        strategyVersionId: (it.strategyVersion && stratByVer.get(Number(it.strategyVersion))?.id) ?? it.strategyVersionId ?? it.strategy_version_id ?? null,
        clientUid: it.clientUid || it.client_uid || makeClientUid('interp'),
        createdAt: createdAt || new Date().toISOString()
      });
      pulled += 1;
    }

    const existingCfgs = await getAll('aiConfigs');
    const cfgByName = new Map(existingCfgs.map((c) => [c.name, c]));
    let hasActiveCfg = existingCfgs.some((c) => c.isActive && !c.deletedAt);
    const incomingCfgs = Array.isArray(changes.aiConfigs) ? changes.aiConfigs : [];
    for (const c of incomingCfgs) {
      if (!c.name) continue;
      const local = cfgByName.get(c.name);
      if (skipDeletedAiConfigs && local?.deletedAt) continue;
      const rUpd = c.updatedAt || c.updated_at || '';
      const lUpd = local?.updatedAt || '';
      if (!local || forced('aiConfigs', c.name) || String(rUpd) >= String(lUpd)) {
        // 服务端直连模式不落明文 Key；离线直连模式带 Key 就更新，空值或掩码保留本机已有值
        const incomingKey = typeof c.apiKey === 'string' ? c.apiKey.trim() : '';
        const key = persistApiKeys && incomingKey && !incomingKey.includes('****')
          ? incomingKey
          : (local?.apiKey || '');
        // 恢复备份时若本机没有激活配置，沿用备份里标记的激活项；日常同步不改变激活选择
        const shouldActivate = activateFirstAiConfig && !hasActiveCfg && c.isActive === true;
        if (shouldActivate) hasActiveCfg = true;
        const rec = {
          ...(local ? { id: local.id } : {}),
          name: c.name,
          provider: c.provider || 'custom',
          baseUrl: c.baseUrl || c.base_url || '',
          apiKey: key,
          model: c.model || '',
          contextWindow: Number(c.contextWindow || c.context_window || 1048576),
          reasoningEffort: c.reasoningEffort || c.reasoning_effort || 'auto',
          isActive: local ? (shouldActivate || Boolean(local.isActive)) : shouldActivate,
          createdAt: c.createdAt || c.created_at || local?.createdAt || new Date().toISOString(),
          updatedAt: rUpd || new Date().toISOString(),
          deletedAt: c.deletedAt ?? c.deleted_at ?? null
        };
        if (local) await putRecord('aiConfigs', rec);
        else await addRecord('aiConfigs', rec);
        pulled += 1;
      }
    }

    return { pulled };
  };

  const exportAccountBundle = async ({ includeKeys = false } = {}) => {
    const [readings, verifications, interpretations, strategies, aiConfigs] = await Promise.all([
      getAll('readings'),
      getAll('verifications'),
      getAll('interpretations'),
      getAll('strategies'),
      getAll('aiConfigs')
    ]);
    const versionById = new Map(strategies.map((s) => [Number(s.id), Number(s.version)]));
    return {
      exportedAt: new Date().toISOString(),
      version: '1.0.0',
      source: 'local-indexeddb',
      // 带上策略版本号，换设备恢复时可按版本重新映射本地 strategyVersionId
      readings: readings.filter((r) => !r.deletedAt).map((r) => ({
        ...r,
        strategyVersion: versionById.get(Number(r.strategyVersionId)) ?? null
      })),
      verifications: verifications.filter((v) => !v.deletedAt),
      interpretations: interpretations.map((it) => ({
        ...it,
        strategyVersion: versionById.get(Number(it.strategyVersionId)) ?? null
      })),
      strategies: strategies.sort((a, b) => Number(a.version) - Number(b.version)),
      aiConfigs: aiConfigs.filter((c) => !c.deletedAt).map((c) => formatAiConfig(c, includeKeys))
    };
  };

  const clearAllData = async () => {
    const db = await getDb();
    const stores = ['readings', 'verifications', 'interpretations', 'strategies', 'optimizations', 'aiConfigs', 'meta'];
    await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      for (const s of stores) tx.objectStore(s).clear();
    });
    db.close();
    dbPromise = null;
    return { cleared: true };
  };

  return {
    listReadings,
    getReading,
    saveReading,
    deleteReading,
    importReadings,
    listInterpretations,
    saveInterpretation,
    upsertVerification,
    getAnalytics,
    listAiConfigs,
    getActiveAiConfig,
    getAiConfigById,
    upsertAiConfig,
    activateAiConfig,
    deleteAiConfig,
    listStrategies,
    getActiveStrategy,
    createStrategyVersion,
    activateStrategyVersion,
    updateCurrentStrategy,
    queryOptimizations,
    listOptimizations,
    createManualLocalProposal,
    runLocalOptimization,
    applyLocalOptimization,
    rollbackLocalOptimization,
    rejectLocalOptimization,
    exportAllForSync,
    applyRemoteSyncChanges,
    exportAccountBundle,
    clearAllData
  };
}

/**
 * 探测服务端 `/api/health` 健康状态与往返延迟（毫秒）。
 * @param {string} [serverUrl=''] - 服务器基址（留空走同源）。
 * @param {number} [timeoutMs=4500] - 单次探测超时毫秒数。
 * @returns {Promise<{ok: boolean, latencyMs: number, status: number, data: object|null}>} 探针结果。
 */
export async function probeServerHealth(serverUrl = '', timeoutMs = 4500) {
  const base = normalizeServerUrl(serverUrl);
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const start = globalThis.performance ? globalThis.performance.now() : Date.now();
  try {
    const res = await fetch(`${base}/api/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: base ? 'omit' : 'same-origin',
      signal: controller.signal
    });
    const end = globalThis.performance ? globalThis.performance.now() : Date.now();
    const latencyMs = Math.max(1, Math.round(end - start));
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : null;
    return {
      ok: res.ok && data?.ok === true && data.service === 'yijing-divination',
      latencyMs,
      status: res.status,
      data
    };
  } catch {
    return { ok: false, latencyMs: 0, status: 0, data: null };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * 判断同步目标是否为本机或内网地址（允许 HTTP，公网仍要求 HTTPS）。
 * @param {string} hostname URL 主机名。
 * @returns {boolean} 是否为回环、私网或链路本地地址。
 */
function isPrivateSyncHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.local') || !host.includes('.')
    || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host)
    || host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host);
}

/**
 * 校验同步目标地址并返回规范化基址。
 * @param {string} serverUrl 服务器根地址（空串表示当前同源）
 * @returns {string} 规范化后的基址
 */
function resolveSyncBase(serverUrl) {
  const base = normalizeServerUrl(serverUrl);
  const effectiveBase = base || (typeof location !== 'undefined' ? location.origin : '');
  if (effectiveBase) {
    let parsed = null;
    try {
      parsed = new URL(effectiveBase);
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isPrivateSyncHost(parsed.hostname)))) {
      throw new Error('同步载荷包含 API Key，公网服务器必须使用 HTTPS；本机与内网地址可用 HTTP');
    }
  }
  return base;
}

/**
 * 执行纯浏览器 IndexedDB ↔ 远程或当前账号服务器的双向增量合并同步（支持指数退避重试与 401/429 状态透传）。
 * @param {object} options - 同步参数。
 * @param {object} options.localClient - `createLocalDataClient()` 返回的本地客户端。
 * @param {string} [options.serverUrl=''] - 同步服务器基址（留空走当前同源站点）。
 * @param {string} [options.token=''] - 账号 Bearer Token。
 * @param {string} [options.since=''] - 可选本地上传过滤起点。
 * @param {string} [options.pullSince] - 服务端已确认的拉取游标，不用于筛选设备本地写入。
 * @param {boolean} [options.persistApiKeys=true] - 是否把服务端下发的 API Key 写入本地 IndexedDB。
 * @param {boolean} [options.keyBackfill=false] - 是否执行一次全量 Key 补全。
 * @param {string} [options.aiConfigsSince=''] - 上次已上传 AI 配置的本地时间戳游标。
 * @param {number} [options.maxRetries=3] - 网络波动或 5xx/429 时的最大指数退避重试次数。
 * @returns {Promise<{ok: boolean, serverTime: string, stats: {pushed: number, pulled: number, merged: number}, attempts: number}>} 同步结果报告。
 */
export async function syncWithAccountServer({
  localClient,
  serverUrl = '',
  token = '',
  since = '',
  pullSince = since,
  persistApiKeys = true,
  keyBackfill = false,
  aiConfigsSince = '',
  conflictPolicy = null,
  conflictKeys = null,
  maxRetries = 3
}) {
  const base = resolveSyncBase(serverUrl);
  const items = await localClient.exportAllForSync({ since, aiConfigsSince, fullAiConfigs: keyBackfill });
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const batches = encodeSyncBatches({
    protocolVersion: 2,
    since: pullSince || undefined,
    items,
    keyBackfill,
    ...(conflictPolicy ? { conflictPolicy, conflictKeys } : {})
  });

  let attempts = 0, data, batchSince = pullSince;
  const stats = { pushed: 0, pulled: 0, merged: 0 };
  for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
    const rawBody = batches[batchIdx];
    const body = batchIdx === 0 || !batchSince
      ? rawBody
      : JSON.stringify({ ...JSON.parse(rawBody), since: batchSince });
    let lastError = null;
    data = null;

    for (let attempt = 1; attempt <= Math.max(1, maxRetries); attempt += 1) {
      attempts++;
      try {
        const res = await fetch(`${base}/api/sync/merge`, {
          method: 'POST',
          headers,
          credentials: base ? 'omit' : 'same-origin',
          redirect: 'error',
          body
        });
        const ct = res.headers.get('content-type') || '';
        const parsed = ct.includes('application/json') ? await res.json() : {};
        if (res.ok) {
          data = parsed;
          lastError = null;
          break;
        }

        const retryAfterHeader = Number.parseInt(res.headers.get('retry-after') || '', 10);
        const retryAfterSec = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
          ? retryAfterHeader
          : Math.max(0, Number(parsed.retryAfterSec || 0));
        const err = new Error(parsed.error || `云端同步失败（HTTP ${res.status}）`);
        err.status = res.status;
        if (retryAfterSec > 0) err.retryAfterSec = retryAfterSec;

        const retryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
        if (!retryable || attempt >= maxRetries) throw err;
        const delayMs = res.status === 429 && retryAfterSec > 0
          ? Math.min(retryAfterSec * 1000, 6000)
          : 600 * (2 ** (attempt - 1));
        await new Promise((resolve) => globalThis.setTimeout(resolve, delayMs));
      } catch (err) {
        lastError = err;
        if (err.status && ![429, 502, 503, 504].includes(err.status)) throw err;
        if (attempt >= maxRetries) throw err;
        await new Promise((resolve) => globalThis.setTimeout(resolve, 600 * (2 ** (attempt - 1))));
      }
    }

    if (lastError || !data) throw lastError || new Error('云端同步失败');

    if (data?.ok !== true || typeof data.serverTime !== 'string' || !Number.isFinite(Date.parse(data.serverTime))
        || !['pushed', 'pulled', 'merged'].every(key => Number.isSafeInteger(data.stats?.[key]) && data.stats[key] >= 0)
        || !['readings', 'verifications', 'interpretations', 'strategies', 'aiConfigs'].every(key => Array.isArray(data.changes?.[key]))) {
      throw new Error('同步服务器未返回有效的合并回执，请检查 API 地址与反向代理配置');
    }
    await localClient.applyRemoteSyncChanges(data.changes, {
      strategyDeployment: data.strategyDeployment,
      persistApiKeys,
      forceKeys: conflictPolicy === 'cloud' ? conflictKeys : null
    });
    for (const key of Object.keys(stats)) stats[key] += data.stats[key];
    batchSince = data.serverTime;
  }
  const serverTime = data.serverTime;
  const configMarker = (items.aiConfigs || []).reduce((max, cfg) => {
    const ts = cfg.updatedAt || cfg.createdAt || '';
    return ts > max ? ts : max;
  }, aiConfigsSince || '');
  if (loadStoragePrefs().token === token) {
    saveStoragePrefs({
      lastSyncedAt: serverTime,
      pendingSyncCount: 0,
      aiConfigsSyncedAt: configMarker,
      ...(keyBackfill ? { keyBackfillDone: true } : {})
    });
  }

  return { ok: true, serverTime, stats, attempts, aiConfigsSyncedAt: configMarker };
}

/**
 * 读取云端账号的完整同步快照，不写入本地数据。
 * @param {{ serverUrl?: string, token?: string }} [options] 服务器基址与 Bearer Token
 * @returns {Promise<object>} 云端各类记录
 */
export async function fetchRemoteSyncSnapshot({ serverUrl = '', token = '' } = {}) {
  const base = resolveSyncBase(serverUrl);
  const res = await fetch(`${base}/api/sync/snapshot`, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}`, Accept: 'application/json' } : { Accept: 'application/json' },
    credentials: base ? 'omit' : 'same-origin',
    redirect: 'error'
  });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : {};
  if (!res.ok) {
    throw Object.assign(new Error(data.error || `读取云端快照失败（HTTP ${res.status}）`), { status: res.status });
  }
  if (data?.ok !== true || !data.changes) throw new Error('云端未返回有效的同步快照');
  return data.changes;
}
