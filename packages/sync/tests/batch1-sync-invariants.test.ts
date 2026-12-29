import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY_CONFIG,
  SYNC_PROTOCOL_VERSION,
  SyncPushPullRequestSchema,
  type SyncAiConfigPayload,
  type SyncReadingPayload,
  type SyncStrategyPayload
} from '@yijing/contracts';
import {
  CloudPreconditionError,
  CloudSyncEngine,
  MemoryLocalRepository,
  ServerSyncEngine,
  SqlLocalRepository,
  compareIsoTimestamps,
  computePreflightDiff,
  createPbkdf2Params,
  computeRecordContentHash,
  computeRecordContentHashSync,
  decodeYijingArchive,
  mergeSyncChanges,
  resolveLwwDecision,
  resolveTombstoneMerge,
  type CloudBlobStore,
  type CloudGetResult,
  type CloudObjectEntry,
  type CloudPutOptions,
  type CloudPutResult,
  type LocalRepository,
  type SqlExecutor,
  type SqlParam
} from '../src/index.js';

function makeReading(chartId: string, overrides: Partial<SyncReadingPayload> = {}): SyncReadingPayload {
  return {
    chartId,
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    deletedAt: null,
    mode: 'liuyao',
    method: 'coins',
    question: `问题 ${chartId}`,
    categoryId: 'general',
    categoryName: '综合占问',
    benName: '乾为天',
    bianName: '',
    ruleSummary: '测试摘要',
    strategyVersion: 1,
    chart: { chartId, lines: [7, 7, 7, 7, 7, 7] },
    ...overrides
  };
}

function makeAiConfig(overrides: Partial<SyncAiConfigPayload> = {}): SyncAiConfigPayload {
  return {
    name: 'MainAI',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test-key',
    hasApiKey: true,
    model: 'deepseek-chat',
    contextWindow: 131072,
    reasoningEffort: 'auto',
    isActive: true,
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

function makeStrategy(version: number, name: string, updatedAt: string): SyncStrategyPayload {
  return {
    version,
    name,
    isActive: version === 1,
    config: structuredClone(DEFAULT_STRATEGY_CONFIG),
    changeSummary: 'summary',
    rationale: 'rationale',
    evidenceChartIds: [],
    createdBy: 'system',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt
  };
}

class MemoryCloudStore implements CloudBlobStore {
  readonly objects = new Map<string, { body: string; etag: string }>();
  private counter = 0;
  readonly targetKey?: string;

  constructor(targetKey?: string) {
    this.targetKey = targetKey;
  }

  async ensureLayout(): Promise<void> {}

  async getObject(relativePath: string): Promise<CloudGetResult | null> {
    const found = this.objects.get(relativePath);
    return found ? { body: found.body, etag: found.etag } : null;
  }

  async putObject(relativePath: string, body: string | Uint8Array, options: CloudPutOptions = {}): Promise<CloudPutResult> {
    const existing = this.objects.get(relativePath);
    if (options.ifNoneMatch === '*' && existing) throw new CloudPreconditionError();
    if (options.ifMatch && existing?.etag !== options.ifMatch) throw new CloudPreconditionError();
    const text = typeof body === 'string' ? body : new TextDecoder().decode(body);
    const etag = `"etag-${++this.counter}"`;
    this.objects.set(relativePath, { body: text, etag });
    return { etag };
  }

  async deleteObject(relativePath: string): Promise<void> {
    this.objects.delete(relativePath);
  }

  async listObjects(prefix: string): Promise<CloudObjectEntry[]> {
    return [...this.objects.entries()]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, value]) => ({ path, etag: value.etag }));
  }
}

function createNodeSqliteExecutor(db: DatabaseSync): SqlExecutor {
  return {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      return db.prepare(sql).all(...params) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      const res = db.prepare(sql).run(...params);
      return { changes: Number(res.changes), lastInsertRowid: res.lastInsertRowid };
    }
  };
}

describe('Batch 1 sync invariants', () => {
  it('shares one content hash across sync/async and strips apiKey/isActive but keeps hasApiKey', async () => {
    const record = makeReading('hash-1');
    expect(computeRecordContentHashSync('readings', record as unknown as Record<string, unknown>))
      .toBe(await computeRecordContentHash('readings', record as unknown as Record<string, unknown>));

    const base = makeAiConfig({ apiKey: 'sk-aaa', isActive: true, hasApiKey: true });
    const other = makeAiConfig({ apiKey: 'sk-bbb', isActive: false, hasApiKey: true });
    const noKey = makeAiConfig({ apiKey: '', isActive: true, hasApiKey: false });
    const hashBase = computeRecordContentHashSync('aiConfigs', base as unknown as Record<string, unknown>);
    const hashOther = computeRecordContentHashSync('aiConfigs', other as unknown as Record<string, unknown>);
    const hashNoKey = computeRecordContentHashSync('aiConfigs', noKey as unknown as Record<string, unknown>);
    expect(hashBase).toBe(hashOther);
    expect(hashBase).not.toBe(hashNoKey);
  });

  it('resolves equal instants deterministically with tombstone priority then contentHash order', () => {
    expect(compareIsoTimestamps('2026-05-01T00:00:00Z', '2026-05-01T08:00:00+08:00')).toBe(0);
    expect(compareIsoTimestamps('2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00Z')).toBe(0);

    const live = makeReading('tie-1', { updatedAt: '2026-05-01T00:00:00.000Z', question: 'live' });
    const tomb = makeReading('tie-1', {
      updatedAt: '2026-05-01T00:00:00.000Z',
      deletedAt: '2026-05-01T00:00:00.000Z',
      question: 'live'
    });
    expect(resolveLwwDecision('readings', live as unknown as Record<string, unknown>, tomb as unknown as Record<string, unknown>).resolution).toBe('incoming');
    expect(resolveLwwDecision('readings', tomb as unknown as Record<string, unknown>, live as unknown as Record<string, unknown>).resolution).toBe('local');

    const variantA = makeReading('tie-1', { updatedAt: '2026-05-01T00:00:00.000Z', question: 'A' });
    const variantB = makeReading('tie-1', { updatedAt: '2026-05-01T00:00:00.000Z', question: 'B' });
    const hashA = computeRecordContentHashSync('readings', variantA as unknown as Record<string, unknown>);
    const hashB = computeRecordContentHashSync('readings', variantB as unknown as Record<string, unknown>);
    const forward = resolveLwwDecision('readings', variantA as unknown as Record<string, unknown>, variantB as unknown as Record<string, unknown>).resolution;
    expect(forward).toBe(hashB > hashA ? 'incoming' : 'local');
    const same = resolveLwwDecision('readings', variantA as unknown as Record<string, unknown>, variantA as unknown as Record<string, unknown>).resolution;
    expect(same).toBe('unchanged');
    expect(resolveLwwDecision('readings', variantA as unknown as Record<string, unknown>, variantB as unknown as Record<string, unknown>, 'both').resolution).toBe('both');
  });

  it('keeps tombstones monotonic with sticky cleared flag across repeated merges', async () => {
    const memory = new MemoryLocalRepository({ ownerId: 'tomb-mem', deviceId: 'dev-tomb-mem' });
    const db = new DatabaseSync(':memory:');
    const sql = new SqlLocalRepository(createNodeSqliteExecutor(db), { ownerId: 'tomb-sql', deviceId: 'dev-tomb-sql' });
    const drivers: LocalRepository[] = [memory, sql];
    for (const repo of drivers) {
      await repo.init();
      await mergeSyncChanges(repo, {
        tombstones: [{ entity: 'readings', key: 't-1', deletedAt: '2026-06-10T00:00:00.000Z', cleared: true }]
      }, { markAppliedDirty: false });
      await mergeSyncChanges(repo, {
        tombstones: [{ entity: 'readings', key: 't-1', deletedAt: '2026-06-01T00:00:00.000Z' }]
      }, { markAppliedDirty: false });
      let tomb = await repo.getTombstone('readings', 't-1');
      expect(tomb?.deletedAt).toBe('2026-06-10T00:00:00.000Z');
      expect(tomb?.cleared).toBe(true);
      await mergeSyncChanges(repo, {
        tombstones: [{ entity: 'readings', key: 't-1', deletedAt: '2026-06-12T00:00:00.000Z' }]
      }, { markAppliedDirty: false });
      tomb = await repo.getTombstone('readings', 't-1');
      expect(tomb?.deletedAt).toBe('2026-06-12T00:00:00.000Z');
      expect(tomb?.cleared).toBe(true);
      const outcome = resolveTombstoneMerge(null, tomb, {
        entity: 'readings',
        key: 't-1',
        deletedAt: '2026-06-02T00:00:00.000Z'
      });
      expect(outcome.apply).toBe(false);
      expect(outcome.outcome).toBe('serverWins');
    }
    db.close();
  });

  it('optimistic clearDirtyChanges never clears newer concurrent dirty entries on Memory and SQL', async () => {
    const memory = new MemoryLocalRepository({ ownerId: 'opt-mem', deviceId: 'dev-opt-mem' });
    const db = new DatabaseSync(':memory:');
    const sql = new SqlLocalRepository(createNodeSqliteExecutor(db), { ownerId: 'opt-sql', deviceId: 'dev-opt-sql' });
    for (const repo of [memory, sql] as LocalRepository[]) {
      await repo.init();
      await repo.upsertReading(makeReading('opt-1', { updatedAt: '2026-06-01T10:00:00.000Z' }));
      await repo.clearDirtyChanges([{
        entity: 'readings',
        key: 'opt-1',
        expectedUpdatedAt: '2026-06-01T09:00:00.000Z',
        expectedDeleted: false
      }]);
      expect((await repo.listDirtyChanges()).some((e) => e.key === 'opt-1')).toBe(true);
      await repo.clearDirtyChanges([{
        entity: 'readings',
        key: 'opt-1',
        expectedUpdatedAt: '2026-06-01T10:00:00.000Z',
        expectedDeleted: false
      }]);
      expect((await repo.listDirtyChanges()).some((e) => e.key === 'opt-1')).toBe(false);

      await Promise.all([
        repo.updateSyncState({ cursor: 77 }),
        repo.updateSyncState({
          lastSyncedAt: '2026-06-30T12:00:00.000Z',
          cloudWatermarks: { 'dev-x': 4 },
          cloudTargetKey: 'webdav|endpoint|/base'
        })
      ]);
      const state = await repo.getSyncState();
      expect(state.cursor).toBe(77);
      expect(state.lastSyncedAt).toBe('2026-06-30T12:00:00.000Z');
      expect(state.cloudWatermarks['dev-x']).toBe(4);
      expect(state.cloudTargetKey).toBe('webdav|endpoint|/base');
    }
    db.close();
  });

  it('migrates legacy sync_state schema columns idempotently and serializes concurrent transactions', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE sync_state (
      owner_id TEXT NOT NULL PRIMARY KEY,
      cursor INTEGER NOT NULL DEFAULT 0,
      device_id TEXT NOT NULL,
      last_synced_at TEXT,
      target_config_json TEXT,
      cloud_watermarks_json TEXT NOT NULL DEFAULT '{}',
      applied_deployment_revision INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )`);
    db.prepare(`INSERT INTO sync_state (owner_id, cursor, device_id, last_synced_at, target_config_json, cloud_watermarks_json, applied_deployment_revision, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run('legacy-owner', 5, 'dev-legacy', null, null, '{}', 0, '2026-01-01T00:00:00.000Z');
    const executor = createNodeSqliteExecutor(db);
    const repo = new SqlLocalRepository(executor, { ownerId: 'legacy-owner' });
    await repo.init();
    await repo.init();
    const state = await repo.updateSyncState({ cursorServerUrl: 'https://sync.example.com', cloudTargetKey: 'webdav|x|/y' });
    expect(state.cursor).toBe(5);
    expect(state.cursorServerUrl).toBe('https://sync.example.com');
    expect(state.cloudTargetKey).toBe('webdav|x|/y');

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const order: string[] = [];
    const first = repo.transaction(async () => {
      order.push('first-start');
      await firstGate;
      order.push('first-rollback');
      throw new Error('tx1 forced rollback');
    });
    const second = repo.transaction(async (txRepo) => {
      order.push('second-run');
      await txRepo.upsertReading(makeReading('tx-two', { updatedAt: '2026-06-02T00:00:00.000Z' }));
      return 'second-ok';
    });
    await Promise.resolve();
    releaseFirst();
    await expect(first).rejects.toThrow(/forced rollback/);
    await expect(second).resolves.toBe('second-ok');
    expect(order.indexOf('second-run')).toBeGreaterThan(order.indexOf('first-rollback'));
    expect(await repo.getReading('tx-two')).not.toBeNull();

    // Memory driver transaction serialization
    const memory = new MemoryLocalRepository({ ownerId: 'tx-mem' });
    await memory.init();
    let releaseMem!: () => void;
    const memGate = new Promise<void>((resolve) => { releaseMem = resolve; });
    const memFirst = memory.transaction(async () => {
      await memGate;
      throw new Error('mem rollback');
    });
    const memSecond = memory.transaction(async (txRepo) => {
      await txRepo.upsertReading(makeReading('mem-two'));
      return 'mem-ok';
    });
    releaseMem();
    await expect(memFirst).rejects.toThrow(/mem rollback/);
    await expect(memSecond).resolves.toBe('mem-ok');
    expect(await memory.getReading('mem-two')).not.toBeNull();
    db.close();
  });

  it('E2EE keyCheck rejects wrong passphrase before writing deltas to an empty manifest', async () => {
    const store = new MemoryCloudStore('webdav:test');
    const repoA = new MemoryLocalRepository({ ownerId: 'kc-a', deviceId: 'dev-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'kc-b', deviceId: 'dev-b' });
    await repoA.init();
    await repoB.init();
    const correct = new CloudSyncEngine({
      repository: repoA,
      store,
      passphrase: 'correct-passphrase-w9',
      kdfIterations: 100000
    });
    await correct.sync();
    const manifestAfterA = JSON.parse(store.objects.get('manifest.json')!.body) as Record<string, unknown>;
    expect(manifestAfterA.keyCheck).toBeTruthy();

    await repoB.upsertReading(makeReading('wrong-pass-leak'));
    const wrong = new CloudSyncEngine({
      repository: repoB,
      store,
      passphrase: 'wrong-passphrase-w9',
      kdfIterations: 100000
    });
    await expect(wrong.sync()).rejects.toThrow(/解密失败/);
    expect([...store.objects.keys()]).toEqual(['manifest.json']);
    expect((await repoB.listDirtyChanges()).some((e) => e.key === 'wrong-pass-leak')).toBe(true);

    await repoA.upsertReading(makeReading('correct-ok'));
    await correct.sync();
    expect([...store.objects.keys()].some((path) => path.startsWith('deltas/'))).toBe(true);
  });

  it('legacy manifest without keyCheck upgrades an empty space by writing keyCheck before pushing deltas', async () => {
    const store = new MemoryCloudStore('legacy-empty');
    store.objects.set('manifest.json', {
      body: JSON.stringify({
        schemaVersion: 1,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        kdf: createPbkdf2Params(100000),
        latestSnapshot: null,
        devices: {},
        updatedAt: '2026-06-01T00:00:00.000Z'
      }),
      etag: '"m1"'
    });
    const repo = new MemoryLocalRepository({ ownerId: 'legacy-empty-repo', deviceId: 'dev-legacy-empty' });
    await repo.init();
    await repo.upsertReading(makeReading('legacy-empty-upgrade'));
    const engine = new CloudSyncEngine({
      repository: repo,
      store,
      passphrase: 'wrong-pass-ayxwv-9',
      kdfIterations: 100000
    });
    await engine.sync();
    const upgraded = JSON.parse(store.objects.get('manifest.json')!.body) as Record<string, unknown>;
    expect(upgraded.keyCheck).toBeTruthy();
    expect([...store.objects.keys()].some((path) => path.startsWith('deltas/'))).toBe(true);
    expect((await repo.listDirtyChanges()).some((entry) => entry.key === 'legacy-empty-upgrade')).toBe(false);

    const wrongRepo = new MemoryLocalRepository({ ownerId: 'legacy-empty-wrong', deviceId: 'dev-legacy-empty-wrong' });
    await wrongRepo.init();
    const wrongEngine = new CloudSyncEngine({
      repository: wrongRepo,
      store,
      passphrase: 'wrong-passphrase-w9',
      kdfIterations: 100000
    });
    await expect(wrongEngine.sync()).rejects.toThrow(/解密失败/);
  });

  it('legacy manifest without keyCheck rejects a wrong passphrase when existing ciphertext cannot be decrypted', async () => {
    const store = new MemoryCloudStore('legacy-nonempty');
    const repo = new MemoryLocalRepository({ ownerId: 'legacy-nonempty-repo', deviceId: 'dev-legacy-nonempty' });
    await repo.init();
    await repo.upsertReading(makeReading('legacy-nonempty-1'));
    const correct = new CloudSyncEngine({
      repository: repo,
      store,
      passphrase: 'correct-passphrase-w9',
      kdfIterations: 100000
    });
    await correct.sync();
    const stripped = JSON.parse(store.objects.get('manifest.json')!.body) as Record<string, unknown>;
    delete stripped.keyCheck;
    const legacyBody = JSON.stringify(stripped);
    store.objects.set('manifest.json', { body: legacyBody, etag: '"legacy-nonempty"' });
    const deltaCountBefore = [...store.objects.keys()].filter((path) => path.startsWith('deltas/')).length;

    const wrong = new CloudSyncEngine({
      repository: repo,
      store,
      passphrase: 'wrong-passphrase-w9',
      kdfIterations: 100000
    });
    await expect(wrong.sync()).rejects.toThrow(/解密失败/);
    expect(store.objects.get('manifest.json')?.body).toBe(legacyBody);
    expect([...store.objects.keys()].filter((path) => path.startsWith('deltas/')).length).toBe(deltaCountBefore);
  });

  it('isolates cloud watermarks per target and never writes server cursor', async () => {
    const store1 = new MemoryCloudStore('store-a');
    const store2 = new MemoryCloudStore('store-b');
    const repoA = new MemoryLocalRepository({ ownerId: 'ct-a', deviceId: 'dev-a' });
    const repoB = new MemoryLocalRepository({ ownerId: 'ct-b', deviceId: 'dev-b' });
    await repoA.init();
    await repoB.init();
    await repoA.updateSyncState({ cursor: 42 });

    await repoA.upsertReading(makeReading('cloud-a'));
    const engineA1 = new CloudSyncEngine({
      repository: repoA,
      store: store1,
      passphrase: 'shared-pass-1',
      kdfIterations: 100000,
      compactionThreshold: 1
    });
    await engineA1.sync();
    expect((await repoA.getSyncState()).cursor).toBe(42);
    expect((await repoA.getSyncState()).cloudTargetKey).toBe('store-a');
    expect((await repoA.getSyncState()).cloudWatermarks['__snapshot__']).toBe(1);

    await repoB.upsertReading(makeReading('cloud-b'));
    const engineB = new CloudSyncEngine({
      repository: repoB,
      store: store2,
      passphrase: 'shared-pass-1',
      kdfIterations: 100000,
      compactionThreshold: 1
    });
    await engineB.sync();

    const engineA2 = new CloudSyncEngine({
      repository: repoA,
      store: store2,
      passphrase: 'shared-pass-1',
      kdfIterations: 100000,
      compactionThreshold: 1
    });
    const res = await engineA2.sync();
    expect(res.pulledSnapshot).toBe(true);
    expect((await repoA.getReading('cloud-b'))?.chartId).toBe('cloud-b');
    expect((await repoA.getSyncState()).cursor).toBe(42);
    expect((await repoA.getSyncState()).cloudTargetKey).toBe('store-b');
  });

  it('deduplicates interpretations only by clientUid, keeps same-millisecond messages, and preserves optimistic dirty guards', async () => {
    class InjectingRepo extends MemoryLocalRepository {
      injected = false;
      override async getVerification(chartId: string) {
        if (!this.injected && chartId === 'race-1') {
          this.injected = true;
          await this.upsertReading(makeReading('race-1', {
            updatedAt: '2026-06-20T12:00:00.000Z',
            question: '用户并发新编辑'
          }));
        }
        return super.getVerification(chartId);
      }
    }
    const repo = new InjectingRepo({ ownerId: 'merge-race', deviceId: 'dev-merge-race' });
    await repo.init();
    await repo.upsertReading(makeReading('race-1', { updatedAt: '2026-06-20T10:00:00.000Z', question: '旧本地' }));
    await mergeSyncChanges(repo, {
      changes: {
        readings: [makeReading('race-1', { updatedAt: '2026-06-20T11:00:00.000Z', question: '远端较新' })],
        verifications: [{
          chartId: 'race-1',
          outcome: 'pending',
          accuracyScore: null,
          timingMatch: 'na',
          actualEvent: '',
          feedbackTags: [],
          userNotes: 'trigger',
          createdAt: '2026-06-20T11:00:00.000Z',
          updatedAt: '2026-06-20T11:00:00.000Z',
          deletedAt: null
        }],
        interpretations: [
          {
            clientUid: 'uid-first',
            chartId: 'race-1',
            role: 'user',
            content: '同毫秒第一条',
            providerName: 'p',
            model: 'm',
            strategyVersion: null,
            promptSnapshot: null,
            usage: null,
            createdAt: '2026-06-20T11:01:00.000Z'
          },
          {
            clientUid: 'uid-second',
            chartId: 'race-1',
            role: 'user',
            content: '同毫秒第二条',
            providerName: 'p',
            model: 'm',
            strategyVersion: null,
            promptSnapshot: null,
            usage: null,
            createdAt: '2026-06-20T11:01:00.000Z'
          }
        ],
        strategies: [],
        aiConfigs: []
      }
    }, { markAppliedDirty: false, now: '2026-06-21T00:00:00.000Z' });
    expect((await repo.getReading('race-1'))?.question).toBe('用户并发新编辑');
    expect((await repo.listInterpretations('race-1')).map((i) => i.clientUid).sort()).toEqual(['uid-first', 'uid-second']);
    expect((await repo.listDirtyChanges()).some((e) => e.entity === 'readings' && e.key === 'race-1')).toBe(true);
  });

  it('keeps duplicate legacy archive interpretations distinct via suffixed fallback clientUid', async () => {
    const legacy = {
      exportedAt: '2025-11-20T12:00:00.000Z',
      version: '1.0.0',
      readings: [
        {
          chartId: 'legacy-dup-1',
          createdAt: '2025-11-10T09:00:00.000Z',
          updatedAt: '2025-11-10T09:00:00.000Z',
          mode: 'liuyao',
          method: 'coins',
          question: '旧版重复对话',
          categoryId: 'general',
          categoryName: '综合占问',
          benName: '乾为天',
          bianName: '',
          ruleSummary: '摘要',
          chart: { chartId: 'legacy-dup-1' }
        }
      ],
      verifications: [],
      interpretations: [
        {
          chartId: 'legacy-dup-1',
          role: 'assistant',
          content: '同毫秒解读一',
          providerName: 'p',
          model: 'm',
          createdAt: '2025-11-10T09:05:00.000Z'
        },
        {
          chartId: 'legacy-dup-1',
          role: 'assistant',
          content: '同毫秒解读二',
          providerName: 'p',
          model: 'm',
          createdAt: '2025-11-10T09:05:00.000Z'
        }
      ],
      strategies: [],
      aiConfigs: []
    };
    const decoded = await decodeYijingArchive(legacy);
    expect(decoded.data.interpretations).toHaveLength(2);
    const uids = decoded.data.interpretations.map((item) => item.clientUid);
    expect(new Set(uids).size).toBe(2);
    expect(uids.every((uid) => uid.length <= 128)).toBe(true);
  });

  it('rejects poison keys listed in 400 details without bisecting legal records', async () => {
    const repo = new MemoryLocalRepository({ ownerId: 'details-poison', deviceId: 'dev-details-poison' });
    await repo.init();
    await repo.upsertReading(makeReading('details-valid', { ruleSummary: '合法' }));
    await repo.upsertReading(makeReading('details-invalid', { ruleSummary: '毒' }));
    let calls = 0;
    const engine = new ServerSyncEngine({
      repository: repo,
      serverUrl: 'http://127.0.0.1:8787',
      authToken: 'tok',
      maxRetries: 0,
      fetch: async (_url, init) => {
        calls += 1;
        const request = SyncPushPullRequestSchema.parse(JSON.parse(String(init?.body)));
        if (calls === 1) {
          expect(request.changes.readings).toHaveLength(2);
          // Server issue paths index into the received array, so resolve the poison index from it
          // (listReadings tie-break order is chartId ASC once createdAt collides).
          const invalidIndex = request.changes.readings.findIndex((r) => r.chartId === 'details-invalid');
          expect(invalidIndex).toBeGreaterThanOrEqual(0);
          return new Response(JSON.stringify({
            error: `changes.readings.${invalidIndex}.chartId: 非法`,
            code: 'VALIDATION_ERROR',
            details: [{ path: ['changes', 'readings', invalidIndex, 'chartId'], message: '非法' }]
          }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
        expect(request.changes.readings.map((r) => r.chartId)).toEqual(['details-valid']);
        return new Response(JSON.stringify({
          ok: true,
          protocolVersion: 3,
          nextCursor: 5,
          serverTime: '2026-06-01T00:00:00.000Z',
          changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
          tombstones: [],
          strategyDeployment: null,
          report: {
            pushed: 1,
            pulled: 0,
            merged: 1,
            conflictCount: 0,
            unchangedCount: 0,
            idempotent: false,
            byEntity: {
              readings: { accepted: 1, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
            }
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    });
    const result = await engine.sync();
    expect(calls).toBe(2);
    expect(result.rejectedKeys).toEqual([
      { entity: 'readings', key: 'details-invalid', status: 400, code: 'VALIDATION_ERROR' }
    ]);
    const dirty = await repo.listDirtyChanges();
    expect(dirty.map((entry) => entry.key)).toEqual(['details-invalid']);
    expect((await repo.getSyncState()).cursor).toBe(5);
  });

  it('preflight diff shares server/client conflict formula', () => {
    const local = [{
      entity: 'readings' as const,
      key: 'pf-1',
      syncSeq: 0,
      updatedAt: '2026-06-01T00:00:00.000Z',
      contentHash: 'a'.repeat(64),
      deleted: false
    }];
    const cloud = [{
      entity: 'readings' as const,
      key: 'pf-1',
      syncSeq: 5,
      updatedAt: '2026-06-01T00:00:00.000Z',
      contentHash: 'b'.repeat(64),
      deleted: false
    }];
    const behind = computePreflightDiff(local, cloud, { baseCursor: 10 });
    expect(behind.conflicts).toHaveLength(0);
    expect(behind.toPushCount).toBe(1);
    const ahead = computePreflightDiff(local, cloud, { baseCursor: 0 });
    expect(ahead.conflicts).toHaveLength(1);
    const pulled = computePreflightDiff([], cloud, { baseCursor: 0 });
    expect(pulled.toPullCount).toBe(1);
  });

  it('engine options acknowledge strategy sync baseline payload validity', () => {
    const strategy = makeStrategy(1, '基线', '2026-01-01T00:00:00.000Z');
    expect(strategy.version).toBe(1);
    expect(SYNC_PROTOCOL_VERSION).toBe(3);
  });
});
