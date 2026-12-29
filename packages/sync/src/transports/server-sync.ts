import {
  isSafeEndpointUrl,
  SYNC_PROTOCOL_VERSION,
  SyncPreflightResponseSchema,
  SyncPushPullResponseSchema,
  type StrategyDeploymentRecord,
  type SyncChangeSet,
  type SyncConflictResolutionItem,
  type SyncEntityType,
  type SyncPreflightRequest,
  type SyncPreflightResponse,
  type SyncPushPullRequest,
  type SyncPushPullResponse,
  type SyncReport
} from '@yijing/contracts';
import {
  buildEntityKeySummaries,
  mergeSyncChanges,
  type MergeSyncResult
} from '../merge.js';
import type { LocalRepository, LocalSnapshot } from '../repository/types.js';

export const DEFAULT_MAX_BATCH_BYTES = 2 * 1024 * 1024;

export interface SyncHttpError extends Error {
  status: number;
  code?: string;
  details?: unknown;
  retryAfterSec?: number;
}

/**
 * Rejected dirty key skipped by poison-record isolation while keeping its dirty entry for later retry.
 */
export interface SyncRejectedKey {
  entity: SyncEntityType;
  key: string;
  status: number;
  code?: string;
}

/**
 * Extract the stable entity key from an outgoing sync change item.
 *
 * @param entity Entity collection name.
 * @param item Sync change item payload.
 * @returns Entity key string or null when not detectable.
 */
function syncItemKey(entity: SyncEntityType, item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;
  if (entity === 'interpretations') {
    return typeof record.clientUid === 'string' ? record.clientUid : null;
  }
  if (entity === 'strategies') {
    return record.version !== undefined && record.version !== null ? String(record.version) : null;
  }
  if (entity === 'aiConfigs') {
    return typeof record.name === 'string' ? record.name : null;
  }
  return typeof record.chartId === 'string' ? record.chartId : null;
}

/**
 * Map server validation issue paths (`details`) back to entity keys rejected in this request.
 *
 * @param request SyncPushPullRequest that received 400/403.
 * @param details Error details payload from server response.
 * @returns Rejected entity identifiers formatted as `entity:key`.
 */
function extractRejectedKeysFromDetails(request: SyncPushPullRequest, details: unknown): string[] {
  if (!Array.isArray(details)) return [];
  const rejected = new Set<string>();
  for (const issue of details) {
    if (!issue || typeof issue !== 'object') continue;
    const path = (issue as { path?: unknown }).path;
    if (!Array.isArray(path) || path.length < 2) continue;
    if (path[0] === 'changes' && typeof path[1] === 'string' && typeof path[2] === 'number') {
      const entity = path[1] as SyncEntityType;
      if (!ENTITY_ORDER.includes(entity)) continue;
      const item = (request.changes[entity] as unknown[])[path[2]];
      const key = syncItemKey(entity, item);
      if (key !== null) rejected.add(`${entity}:${key}`);
    } else if (path[0] === 'tombstones' && typeof path[1] === 'number') {
      const tomb = request.tombstones[path[1]];
      if (tomb) rejected.add(`${tomb.entity}:${tomb.key}`);
    }
  }
  return [...rejected];
}

/**
 * Validate and normalize a self-hosted sync server base URL.
 * Enforces HTTPS for public hosts while permitting HTTP for loopback and RFC1918/private LAN hosts.
 *
 * @param rawUrl Candidate server root URL.
 * @returns Normalized base URL without trailing slash.
 */
export function assertSafeSyncUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!isSafeEndpointUrl(trimmed, true)) {
    throw new Error('同步服务器在公网环境必须使用 HTTPS，且不能包含内嵌凭据或云元数据地址');
  }
  const parsed = new URL(trimmed);
  if (parsed.search || parsed.hash) {
    throw new Error('同步服务器地址不能包含查询参数或锚点');
  }
  return parsed.href.replace(/\/+$/, '');
}

const ENTITY_ORDER: readonly SyncEntityType[] = [
  'strategies',
  'readings',
  'verifications',
  'interpretations',
  'aiConfigs'
];

function emptyChanges(): SyncChangeSet {
  return {
    readings: [],
    verifications: [],
    interpretations: [],
    strategies: [],
    aiConfigs: []
  };
}

/**
 * Split a Sync v3 push-pull request into UTF-8 byte-bounded batches ordered by entity dependency.
 *
 * @param request Full SyncPushPullRequest payload.
 * @param maxBatchBytes Maximum serialized JSON byte size per batch (default 2 MiB).
 * @returns One or more SyncPushPullRequest batches each within `maxBatchBytes`.
 */
export function encodeSyncPushPullBatches(
  request: SyncPushPullRequest,
  maxBatchBytes = DEFAULT_MAX_BATCH_BYTES
): SyncPushPullRequest[] {
  if (!Number.isFinite(maxBatchBytes) || maxBatchBytes <= 0) {
    throw new Error(`单批字节上限必须为正数，当前收到: ${String(maxBatchBytes)}`);
  }
  const encoder = new TextEncoder();
  const byteLength = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;
  const decisionId = (decision: SyncConflictResolutionItem): string => `${decision.entity}:${decision.key}`;
  const itemKey = syncItemKey;

  const decisionByKey = new Map<string, SyncConflictResolutionItem>();
  for (const decision of request.conflictDecisions) {
    decisionByKey.set(decisionId(decision), decision);
  }
  const presentKeys = new Set<string>();
  for (const entity of ENTITY_ORDER) {
    for (const item of request.changes[entity] as unknown[]) {
      const key = itemKey(entity, item);
      if (key !== null) presentKeys.add(`${entity}:${key}`);
    }
  }
  for (const tomb of request.tombstones) {
    presentKeys.add(`${tomb.entity}:${tomb.key}`);
  }
  const unmatchedDecisions = request.conflictDecisions.filter((decision) => !presentKeys.has(decisionId(decision)));

  const makeShell = (decisions: SyncConflictResolutionItem[]): SyncPushPullRequest => ({
    protocolVersion: request.protocolVersion,
    cursor: request.cursor,
    deviceId: request.deviceId,
    changes: emptyChanges(),
    tombstones: [],
    conflictDecisions: decisions,
    includeAiKeys: request.includeAiKeys
  });

  const batches: SyncPushPullRequest[] = [];
  let current = makeShell([...unmatchedDecisions]);
  let currentBytes = byteLength(current);
  const currentDecisionIds = new Set(current.conflictDecisions.map(decisionId));

  const flush = (): void => {
    batches.push(current);
    current = makeShell([]);
    currentBytes = byteLength(current);
    currentDecisionIds.clear();
  };

  const addItem = (
    decisionKey: string | null,
    item: unknown,
    target: 'tombstones' | SyncEntityType,
    oversizedMessage: string
  ): void => {
    const itemBytes = byteLength(item);
    const decision = decisionKey !== null ? decisionByKey.get(decisionKey) : undefined;
    const decisionBytesFor = (d: SyncConflictResolutionItem): number => (
      byteLength(d) + (current.conflictDecisions.length > 0 ? 1 : 0)
    );
    const countBefore = target === 'tombstones'
      ? current.tombstones.length
      : (current.changes[target] as unknown[]).length;
    let neededDecision = decision && !currentDecisionIds.has(decisionId(decision)) ? decision : null;
    if (currentBytes + (neededDecision ? decisionBytesFor(neededDecision) : 0) + itemBytes + (countBefore > 0 ? 1 : 0) > maxBatchBytes) {
      const freshShellBytes = byteLength(makeShell(decision ? [decision] : []));
      if (freshShellBytes + itemBytes > maxBatchBytes) {
        const err = new Error(oversizedMessage) as SyncHttpError;
        err.status = 413;
        throw err;
      }
      flush();
      neededDecision = decision && !currentDecisionIds.has(decisionId(decision)) ? decision : null;
    }
    if (neededDecision) {
      const increment = decisionBytesFor(neededDecision);
      current.conflictDecisions.push(neededDecision);
      currentDecisionIds.add(decisionId(neededDecision));
      currentBytes += increment;
    }
    if (target === 'tombstones') {
      currentBytes += itemBytes + (current.tombstones.length > 0 ? 1 : 0);
      current.tombstones.push(item as SyncPushPullRequest['tombstones'][number]);
    } else {
      const list = current.changes[target] as unknown[];
      currentBytes += itemBytes + (list.length > 0 ? 1 : 0);
      list.push(item);
    }
  };

  for (const entity of ENTITY_ORDER) {
    for (const item of request.changes[entity] as unknown[]) {
      const key = itemKey(entity, item);
      addItem(
        key !== null ? `${entity}:${key}` : null,
        item,
        entity,
        `单条 ${entity} 同步记录超过单批字节上限 (${maxBatchBytes} bytes)`
      );
    }
  }

  for (const tomb of request.tombstones) {
    addItem(
      `${tomb.entity}:${tomb.key}`,
      tomb,
      'tombstones',
      `单条同步墓碑记录超过单批字节上限 (${maxBatchBytes} bytes)`
    );
  }

  batches.push(current);
  return batches;
}

export interface ServerSyncEngineOptions {
  repository: LocalRepository;
  serverUrl: string;
  authToken?: string;
  getAuthToken?: () => string | Promise<string>;
  deviceId?: string;
  includeAiKeys?: boolean;
  maxBatchBytes?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface ServerSyncRunOptions {
  conflictDecisions?: readonly SyncConflictResolutionItem[];
  fullPush?: boolean;
  includeAiKeys?: boolean;
}

export interface ServerSyncResult {
  ok: true;
  protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  cursor: number;
  serverTime: string;
  attempts: number;
  batchCount: number;
  report: SyncReport;
  mergeResult: MergeSyncResult;
  rejectedKeys: SyncRejectedKey[];
  strategyDeployment: StrategyDeploymentRecord | null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/**
 * 从待推送快照中剔除客户端选择 `cloud`（云端胜出）的冲突项，
 * 避免本地变更在服务端裁决后再次覆盖云端记录。
 *
 * @param snapshot 待推送的本地变更快照
 * @param decisions 预检阶段产出的冲突决策列表
 * @returns 过滤后的待推送快照
 */
function filterOutgoingByDecisions(
  snapshot: LocalSnapshot,
  decisions: readonly SyncConflictResolutionItem[]
): LocalSnapshot {
  const cloudSkip = new Set(
    decisions.filter((d) => d.decision === 'cloud').map((d) => `${d.entity}:${d.key}`)
  );
  if (cloudSkip.size === 0) return snapshot;

  return {
    changes: {
      readings: snapshot.changes.readings.filter((r) => !cloudSkip.has(`readings:${r.chartId}`)),
      verifications: snapshot.changes.verifications.filter((v) => !cloudSkip.has(`verifications:${v.chartId}`)),
      interpretations: snapshot.changes.interpretations.filter((i) => !cloudSkip.has(`interpretations:${i.clientUid}`)),
      strategies: snapshot.changes.strategies.filter((s) => !cloudSkip.has(`strategies:${s.version}`)),
      aiConfigs: snapshot.changes.aiConfigs.filter((c) => !cloudSkip.has(`aiConfigs:${c.name}`))
    },
    tombstones: snapshot.tombstones.filter((t) => !cloudSkip.has(`${t.entity}:${t.key}`))
  };
}

/**
 * Self-hosted Server Sync v3 client engine talking to `/api/v1/sync/preflight` and `/api/v1/sync/push-pull`.
 * Enforces monotonic `syncSeq` cursors, HTTPS on public hosts, payload batching, and 429/5xx exponential backoff.
 */
export class ServerSyncEngine {
  private readonly repo: LocalRepository;
  private readonly baseUrl: string;
  private readonly authToken?: string;
  private readonly getAuthToken?: () => string | Promise<string>;
  private readonly explicitDeviceId?: string;
  private readonly includeAiKeys: boolean;
  private readonly maxBatchBytes: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  constructor(options: ServerSyncEngineOptions) {
    this.repo = options.repository;
    this.baseUrl = assertSafeSyncUrl(options.serverUrl);
    this.authToken = options.authToken;
    this.getAuthToken = options.getAuthToken;
    this.explicitDeviceId = options.deviceId;
    this.includeAiKeys = options.includeAiKeys ?? true;
    this.maxBatchBytes = options.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES;
    this.maxRetries = Math.max(0, Math.min(8, Math.floor(options.maxRetries ?? 3)));
    this.baseDelayMs = Math.max(10, options.baseDelayMs ?? 300);
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.sleepImpl = options.sleep ?? defaultSleep;
  }

  private async resolveHeaders(): Promise<Record<string, string>> {
    const token = this.getAuthToken ? await this.getAuthToken() : (this.authToken ?? '');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  private async postJsonWithRetry(
    path: string,
    body: unknown
  ): Promise<{ json: unknown; attempts: number }> {
    const headers = await this.resolveHeaders();
    const serialized = JSON.stringify(body);
    let attempts = 0;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      attempts += 1;
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method: 'POST',
          headers,
          body: serialized,
          redirect: 'error',
          signal: AbortSignal.timeout(this.timeoutMs)
        });
      } catch (err) {
        if (attempt < this.maxRetries) {
          await this.sleepImpl(this.baseDelayMs * (2 ** attempt));
          continue;
        }
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`同步请求网络失败（已重试 ${attempt} 次）: ${message}`);
      }

      const rawText = await res.text();
      let parsed: Record<string, unknown> = {};
      if (rawText.trim().startsWith('{')) {
        try {
          parsed = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
      }
      if (res.ok) {
        return { json: parsed, attempts };
      }

      const retryable = res.status === 429 || res.status >= 500;
      const retryAfterHeader = Number(res.headers.get('retry-after'));
      const retryAfterSec = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
        ? retryAfterHeader
        : (typeof parsed.retryAfterSec === 'number' && parsed.retryAfterSec > 0 ? parsed.retryAfterSec : undefined);

      if (retryable && attempt < this.maxRetries) {
        const waitMs = res.status === 429 && retryAfterSec !== undefined
          ? Math.min(10000, retryAfterSec * 1000)
          : this.baseDelayMs * (2 ** attempt);
        await this.sleepImpl(waitMs);
        continue;
      }

      const errMsg = typeof parsed.error === 'string' && parsed.error
        ? parsed.error
        : `同步请求失败 (HTTP ${res.status})`;
      const httpErr = new Error(errMsg) as SyncHttpError;
      httpErr.status = res.status;
      if (typeof parsed.code === 'string') httpErr.code = parsed.code;
      if (parsed.details !== undefined) httpErr.details = parsed.details;
      if (retryAfterSec !== undefined) httpErr.retryAfterSec = retryAfterSec;
      throw httpErr;
    }

    throw new Error('同步请求超过最大重试次数');
  }

  /**
   * Call `/api/v1/sync/preflight` to compute delta counts and conflicting entity pairs without mutating state.
   *
   * @returns Validated SyncPreflightResponse.
   */
  async preflight(): Promise<SyncPreflightResponse> {
    const syncState = await this.repo.getSyncState();
    const snapshot = await this.repo.exportSnapshot({
      includeDeleted: true,
      includeAiKeys: this.includeAiKeys
    });
    const localKeys = await buildEntityKeySummaries(snapshot);
    const cursorMatchesServer = !syncState.cursorServerUrl || syncState.cursorServerUrl === this.baseUrl;
    const payload: SyncPreflightRequest = {
      protocolVersion: SYNC_PROTOCOL_VERSION,
      deviceId: this.explicitDeviceId ?? syncState.deviceId,
      cursor: cursorMatchesServer ? syncState.cursor : 0,
      localKeys
    };
    const { json } = await this.postJsonWithRetry('/api/v1/sync/preflight', payload);
    return SyncPreflightResponseSchema.parse(json);
  }

  /**
   * Execute bidirectional Sync Protocol v3 push-pull against `/api/v1/sync/push-pull`.
   *
   * @param options Optional conflict decisions, full-push toggle, and API key inclusion flag.
   * @returns Monotonic cursor, aggregated receipt report, and merge details.
   */
  async sync(options: ServerSyncRunOptions = {}): Promise<ServerSyncResult> {
    const syncState = await this.repo.getSyncState();
    const deviceId = this.explicitDeviceId ?? syncState.deviceId;
    const includeAiKeys = options.includeAiKeys ?? this.includeAiKeys;
    const decisions = [...(options.conflictDecisions ?? [])];
    const cursorMatchesServer = !syncState.cursorServerUrl || syncState.cursorServerUrl === this.baseUrl;
    const effectiveCursor = cursorMatchesServer ? syncState.cursor : 0;

    const dirtyBeforePush = await this.repo.listDirtyChanges();
    const dirtyBeforeById = new Map(
      dirtyBeforePush.map((entry) => [`${entry.entity}:${entry.key}`, entry])
    );
    const outgoingRaw = options.fullPush || effectiveCursor === 0
      ? await this.repo.exportSnapshot({ includeDeleted: true, includeAiKeys })
      : await this.repo.exportDirtyChanges({ includeAiKeys });

    // Ensure any explicit 'local' conflict overrides are included even if not marked dirty
    for (const item of decisions) {
      if (item.decision !== 'local') continue;
      if (item.entity === 'readings' && !outgoingRaw.changes.readings.some((r) => r.chartId === item.key)) {
        const rec = await this.repo.getReading(item.key);
        if (rec) outgoingRaw.changes.readings.push(rec);
      } else if (item.entity === 'verifications' && !outgoingRaw.changes.verifications.some((v) => v.chartId === item.key)) {
        const rec = await this.repo.getVerification(item.key);
        if (rec) outgoingRaw.changes.verifications.push(rec);
      } else if (item.entity === 'aiConfigs' && !outgoingRaw.changes.aiConfigs.some((c) => c.name === item.key)) {
        const rec = await this.repo.getAiConfig(item.key);
        if (rec) outgoingRaw.changes.aiConfigs.push(rec);
      } else if (item.entity === 'strategies' && !outgoingRaw.changes.strategies.some((s) => String(s.version) === item.key)) {
        const rec = await this.repo.getStrategy(Number(item.key));
        if (rec) outgoingRaw.changes.strategies.push(rec);
      }
    }

    const outgoing = filterOutgoingByDecisions(outgoingRaw, decisions);
    const batches = encodeSyncPushPullBatches(
      {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: effectiveCursor,
        deviceId,
        changes: outgoing.changes,
        tombstones: outgoing.tombstones,
        conflictDecisions: decisions,
        includeAiKeys
      },
      this.maxBatchBytes
    );

    let currentCursor = effectiveCursor;
    let totalAttempts = 0;
    let lastResponse: SyncPushPullResponse | null = null;
    let lastDeployment: StrategyDeploymentRecord | null = null;
    let lastServerTime = new Date().toISOString();
    const aggregatedReport: SyncReport = {
      pushed: 0,
      pulled: 0,
      merged: 0,
      conflictCount: 0,
      unchangedCount: 0,
      idempotent: true,
      byEntity: {
        readings: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
        verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
        interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
        strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
        aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
      }
    };
    const allDuplicated: MergeSyncResult['duplicatedKeys'] = [];
    const rejectedKeys: SyncRejectedKey[] = [];
    const rejectedIds = new Set<string>();
    let anyDeploymentApplied = false;
    // Server is the single conflict authority during response merge: every decision is treated as
    // accepting the already-resolved server row (never fork again locally).
    const responseDecisions: SyncConflictResolutionItem[] = decisions.map((item) => ({
      ...item,
      decision: 'cloud' as const
    }));

    const requestEntries = (request: SyncPushPullRequest): Array<{ entity: SyncEntityType; key: string }> => {
      const entries: Array<{ entity: SyncEntityType; key: string }> = [];
      for (const entity of ENTITY_ORDER) {
        for (const item of request.changes[entity] as unknown[]) {
          const key = syncItemKey(entity, item);
          if (key !== null) entries.push({ entity, key });
        }
      }
      for (const tomb of request.tombstones) entries.push({ entity: tomb.entity, key: tomb.key });
      return entries;
    };

    const persistProgress = async (
      request: SyncPushPullRequest,
      response: SyncPushPullResponse
    ): Promise<void> => {
      await this.repo.updateSyncState({
        cursor: currentCursor,
        cursorServerUrl: this.baseUrl,
        deviceId,
        lastSyncedAt: response.serverTime
      });
      const entries = requestEntries(request);
      if (entries.length === 0) return;
      const report = response.report;
      const allowed = Array.isArray(report.acceptedKeys) && Array.isArray(report.unchangedKeys)
        ? new Set([...report.acceptedKeys, ...report.unchangedKeys].map((item) => `${item.entity}:${item.key}`))
        : null;
      const expectations = entries
        .filter((entry) => {
          const id = `${entry.entity}:${entry.key}`;
          if (rejectedIds.has(id)) return false;
          if (allowed && !allowed.has(id)) return false;
          return dirtyBeforeById.has(id);
        })
        .map((entry) => {
          const before = dirtyBeforeById.get(`${entry.entity}:${entry.key}`)!;
          return {
            entity: entry.entity,
            key: entry.key,
            expectedUpdatedAt: before.updatedAt,
            expectedDeleted: before.deleted
          };
        });
      if (expectations.length > 0) await this.repo.clearDirtyChanges(expectations);
    };

    const handleResponse = async (
      request: SyncPushPullRequest,
      response: SyncPushPullResponse
    ): Promise<void> => {
      if (response.nextCursor < currentCursor) {
        throw new Error(`同步游标异常回退：服务端返回 ${response.nextCursor} < 当前游标 ${currentCursor}`);
      }
      const mergeResult = await mergeSyncChanges(
        this.repo,
        {
          changes: response.changes,
          tombstones: response.tombstones,
          strategyDeployment: response.strategyDeployment
        },
        {
          conflictDecisions: responseDecisions,
          persistApiKeys: includeAiKeys,
          acceptClearReceipts: true,
          markAppliedDirty: false,
          markConflictCopyDirty: true,
          now: response.serverTime
        }
      );

      currentCursor = response.nextCursor;
      lastResponse = response;
      lastServerTime = response.serverTime;
      if (response.strategyDeployment) lastDeployment = response.strategyDeployment;
      if (mergeResult.appliedDeployment) anyDeploymentApplied = true;
      allDuplicated.push(...mergeResult.duplicatedKeys, ...(response.duplicatedKeys ?? []));

      aggregatedReport.pushed += response.report.pushed;
      aggregatedReport.pulled += mergeResult.report.pulled;
      aggregatedReport.merged += response.report.pushed + mergeResult.report.pulled;
      aggregatedReport.conflictCount += Math.max(response.report.conflictCount, mergeResult.report.conflictCount);
      aggregatedReport.unchangedCount += response.report.unchangedCount + mergeResult.report.unchangedCount;
      aggregatedReport.idempotent = aggregatedReport.pushed === 0 && aggregatedReport.pulled === 0;

      for (const entity of ENTITY_ORDER) {
        const dst = aggregatedReport.byEntity[entity];
        const srv = response.report.byEntity[entity];
        const loc = mergeResult.report.byEntity[entity];
        dst.accepted += srv.accepted;
        dst.unchanged += srv.unchanged + loc.unchanged;
        dst.serverWins += srv.serverWins + loc.serverWins;
        dst.duplicated += srv.duplicated + loc.duplicated;
        dst.pulled += loc.pulled;
      }
      await persistProgress(request, response);
    };

    interface SyncUnit {
      id: string;
      entity: SyncEntityType;
      key: string;
      target: SyncEntityType | 'tombstones';
      item: unknown;
      decision?: SyncConflictResolutionItem;
    }

    const processUnits = async (
      units: SyncUnit[],
      sourceBatch: SyncPushPullRequest,
      unmatchedDecisions: readonly SyncConflictResolutionItem[]
    ): Promise<void> => {
      const decisionsByKey = new Map(
        sourceBatch.conflictDecisions.map((item) => [`${item.entity}:${item.key}`, item])
      );
      const request: SyncPushPullRequest = {
        ...sourceBatch,
        cursor: currentCursor,
        changes: emptyChanges(),
        tombstones: [],
        conflictDecisions: [...unmatchedDecisions]
      };
      const decisionIds = new Set(request.conflictDecisions.map((item) => `${item.entity}:${item.key}`));
      for (const unit of units) {
        if (unit.target === 'tombstones') {
          request.tombstones.push(unit.item as SyncPushPullRequest['tombstones'][number]);
        } else {
          (request.changes[unit.target] as unknown[]).push(unit.item);
        }
        const decision = decisionsByKey.get(unit.id) ?? unit.decision;
        if (decision && !decisionIds.has(unit.id)) {
          request.conflictDecisions.push(decision);
          decisionIds.add(unit.id);
        }
      }

      try {
        const { json, attempts } = await this.postJsonWithRetry('/api/v1/sync/push-pull', request);
        totalAttempts += attempts;
        const response = SyncPushPullResponseSchema.parse(json);
        await handleResponse(request, response);
      } catch (err) {
        if (!(err instanceof Error) || !('status' in err)) throw err;
        const httpErr = err as SyncHttpError;
        if (httpErr.status !== 400 && httpErr.status !== 403) throw err;
        const rejectedFromDetails = extractRejectedKeysFromDetails(request, httpErr.details);
        const rejectedHere = new Set(rejectedFromDetails);
        const matchedRejected = units.filter((unit) => rejectedHere.has(unit.id));
        if (matchedRejected.length > 0) {
          for (const unit of matchedRejected) {
            if (!rejectedIds.has(unit.id)) {
              rejectedIds.add(unit.id);
              rejectedKeys.push({
                entity: unit.entity,
                key: unit.key,
                status: httpErr.status,
                ...(httpErr.code ? { code: httpErr.code } : {})
              });
            }
          }
          const remaining = units.filter((unit) => !rejectedHere.has(unit.id));
          if (remaining.length > 0) await processUnits(remaining, sourceBatch, unmatchedDecisions);
          return;
        }
        if (units.length <= 1) {
          const unit = units[0];
          if (!unit) throw err;
          if (!rejectedIds.has(unit.id)) {
            rejectedIds.add(unit.id);
            rejectedKeys.push({
              entity: unit.entity,
              key: unit.key,
              status: httpErr.status,
              ...(httpErr.code ? { code: httpErr.code } : {})
            });
          }
          return;
        }
        const mid = Math.floor(units.length / 2);
        await processUnits(units.slice(0, mid), sourceBatch, unmatchedDecisions);
        await processUnits(units.slice(mid), sourceBatch, unmatchedDecisions);
      }
    };

    for (const batch of batches) {
      const units: SyncUnit[] = [];
      for (const entity of ENTITY_ORDER) {
        for (const item of batch.changes[entity] as unknown[]) {
          const key = syncItemKey(entity, item);
          if (key === null) continue;
          units.push({
            id: `${entity}:${key}`,
            entity,
            key,
            target: entity,
            item
          });
        }
      }
      for (const tomb of batch.tombstones) {
        units.push({
          id: `${tomb.entity}:${tomb.key}`,
          entity: tomb.entity,
          key: tomb.key,
          target: 'tombstones',
          item: tomb
        });
      }
      const batchDecisions = new Map(
        batch.conflictDecisions.map((item) => [`${item.entity}:${item.key}`, item])
      );
      for (const unit of units) {
        const decision = batchDecisions.get(unit.id);
        if (decision) unit.decision = decision;
      }
      const batchUnitIds = new Set(units.map((unit) => unit.id));
      const batchUnmatchedDecisions = batch.conflictDecisions.filter(
        (item) => !batchUnitIds.has(`${item.entity}:${item.key}`)
      );
      await processUnits(units, { ...batch, cursor: currentCursor }, batchUnmatchedDecisions);
    }

    if (lastResponse) {
      await this.repo.updateSyncState({
        cursor: currentCursor,
        cursorServerUrl: this.baseUrl,
        deviceId,
        lastSyncedAt: lastServerTime
      });
    }

    return {
      ok: true,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      cursor: currentCursor,
      serverTime: lastServerTime,
      attempts: totalAttempts,
      batchCount: batches.length,
      report: aggregatedReport,
      mergeResult: {
        report: aggregatedReport,
        duplicatedKeys: allDuplicated,
        appliedDeployment: anyDeploymentApplied
      },
      rejectedKeys,
      strategyDeployment: lastDeployment
    };
  }
}
