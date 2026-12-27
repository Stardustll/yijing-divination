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
  retryAfterSec?: number;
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
  const itemKey = (entity: SyncEntityType, item: unknown): string | null => {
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
  };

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
  strategyDeployment: StrategyDeploymentRecord | null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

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
      const parsed = rawText.trim().startsWith('{') ? (JSON.parse(rawText) as Record<string, unknown>) : {};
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
    const payload: SyncPreflightRequest = {
      protocolVersion: SYNC_PROTOCOL_VERSION,
      deviceId: this.explicitDeviceId ?? syncState.deviceId,
      cursor: syncState.cursor,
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

    const dirtyBeforePush = await this.repo.listDirtyChanges();
    const dirtyBeforeById = new Map(
      dirtyBeforePush.map((entry) => [`${entry.entity}:${entry.key}`, entry])
    );
    const outgoingRaw = options.fullPush || syncState.cursor === 0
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
    const pushedKeys: Array<{ entity: SyncEntityType; key: string }> = [
      ...outgoing.changes.readings.map((r) => ({ entity: 'readings' as const, key: r.chartId })),
      ...outgoing.changes.verifications.map((v) => ({ entity: 'verifications' as const, key: v.chartId })),
      ...outgoing.changes.interpretations.map((i) => ({ entity: 'interpretations' as const, key: i.clientUid })),
      ...outgoing.changes.strategies.map((s) => ({ entity: 'strategies' as const, key: String(s.version) })),
      ...outgoing.changes.aiConfigs.map((c) => ({ entity: 'aiConfigs' as const, key: c.name })),
      ...outgoing.tombstones.map((t) => ({ entity: t.entity, key: t.key }))
    ];

    const batches = encodeSyncPushPullBatches(
      {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: syncState.cursor,
        deviceId,
        changes: outgoing.changes,
        tombstones: outgoing.tombstones,
        conflictDecisions: decisions,
        includeAiKeys
      },
      this.maxBatchBytes
    );

    let currentCursor = syncState.cursor;
    let totalAttempts = 0;
    let lastResponse: SyncPushPullResponse | null = null;
    let lastDeployment: StrategyDeploymentRecord | null = null;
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
    let anyDeploymentApplied = false;

    for (const batch of batches) {
      const requestPayload: SyncPushPullRequest = { ...batch, cursor: currentCursor };
      const { json, attempts } = await this.postJsonWithRetry('/api/v1/sync/push-pull', requestPayload);
      totalAttempts += attempts;
      const response = SyncPushPullResponseSchema.parse(json);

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
          conflictDecisions: decisions,
          persistApiKeys: includeAiKeys,
          acceptClearReceipts: true,
          markAppliedDirty: false,
          markConflictCopyDirty: true,
          now: response.serverTime
        }
      );

      currentCursor = response.nextCursor;
      lastResponse = response;
      if (response.strategyDeployment) lastDeployment = response.strategyDeployment;
      if (mergeResult.appliedDeployment) anyDeploymentApplied = true;
      allDuplicated.push(...mergeResult.duplicatedKeys);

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
    }

    const pushedKeyIds = new Set(pushedKeys.map((item) => `${item.entity}:${item.key}`));
    const dirtyAfterPush = await this.repo.listDirtyChanges();
    const clearableDirty = dirtyAfterPush.filter((entry) => {
      const id = `${entry.entity}:${entry.key}`;
      if (!pushedKeyIds.has(id)) return false;
      const expected = dirtyBeforeById.get(id);
      return expected !== undefined
        && expected.updatedAt === entry.updatedAt
        && expected.deleted === entry.deleted;
    });
    if (clearableDirty.length > 0) {
      await this.repo.clearDirtyChanges(
        clearableDirty.map((entry) => ({ entity: entry.entity, key: entry.key }))
      );
    }
    const serverTime = lastResponse!.serverTime;
    await this.repo.updateSyncState({
      cursor: currentCursor,
      deviceId,
      lastSyncedAt: serverTime
    });

    return {
      ok: true,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      cursor: currentCursor,
      serverTime,
      attempts: totalAttempts,
      batchCount: batches.length,
      report: aggregatedReport,
      mergeResult: {
        report: aggregatedReport,
        duplicatedKeys: allDuplicated,
        appliedDeployment: anyDeploymentApplied
      },
      strategyDeployment: lastDeployment
    };
  }
}
