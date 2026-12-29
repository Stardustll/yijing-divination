import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY_CONFIG,
  S3TargetConfigSchema,
  SYNC_PROTOCOL_VERSION,
  SyncPushPullRequestSchema,
  type SyncAiConfigPayload
} from '@yijing/contracts';
import {
  clearDerivedKeyCache,
  CloudPreconditionError,
  CloudSyncEngine,
  IndexedDbLocalRepository,
  MemoryLocalRepository,
  mergeSyncChanges,
  resolveLwwDecision,
  S3SyncTransport,
  ServerSyncEngine,
  signS3Request,
  type CloudBlobStore,
  type CloudGetResult,
  type CloudObjectEntry,
  type CloudPutOptions,
  type CloudPutResult
} from '../src/index.js';
import { encryptBlobEnvelope, createPbkdf2Params } from '../src/crypto/e2ee.js';

function makeAiConfig(overrides: Partial<SyncAiConfigPayload> = {}): SyncAiConfigPayload {
  return {
    name: 'DeepSeek',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-old-key-1111',
    hasApiKey: true,
    model: 'deepseek-chat',
    contextWindow: 131072,
    reasoningEffort: 'auto',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

describe('Phase 3 sync P1 regressions', () => {
  it('applies API key rotation even when contentHash and timestamp match', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-key-rot' });
    await repo.init();
    await repo.upsertAiConfig(makeAiConfig({ apiKey: 'sk-old-key-1111' }));

    const incoming = makeAiConfig({ apiKey: 'sk-new-key-2222' });
    const lww = resolveLwwDecision(
      'aiConfigs',
      makeAiConfig({ apiKey: 'sk-old-key-1111' }) as unknown as Record<string, unknown>,
      incoming as unknown as Record<string, unknown>
    );
    expect(lww.resolution).toBe('incoming');

    const res = await mergeSyncChanges(
      repo,
      {
        changes: {
          readings: [],
          verifications: [],
          interpretations: [],
          strategies: [],
          aiConfigs: [incoming]
        }
      },
      { persistApiKeys: true }
    );
    expect(res.report.byEntity.aiConfigs.accepted).toBe(1);
    expect((await repo.getAiConfig('DeepSeek'))?.apiKey).toBe('sk-new-key-2222');
  });

  it('sorts AWS SigV4 canonical query parameters in strict ASCII code-point order', async () => {
    const signed = await signS3Request({
      method: 'GET',
      url: 'https://s3.example.com/bucket?z=1&B=2&a=3&A=4',
      region: 'us-east-1',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      date: new Date('2026-01-01T00:00:00.000Z')
    });
    const canonicalQueryLine = signed.canonicalRequest.split('\n')[2];
    expect(canonicalQueryLine).toBe('A=4&B=2&a=3&z=1');
  });

  it('rejects repeated S3 ListObjectsV2 continuation token and invalid region/accessKeyId', async () => {
    expect(S3TargetConfigSchema.safeParse({
      provider: 's3',
      endpointUrl: 'https://s3.example.com',
      region: 'us-east-1/evil',
      bucket: 'my-bucket',
      accessKeyId: 'AKIA',
      secretAccessKey: 'SEC'
    }).success).toBe(false);
    expect(S3TargetConfigSchema.safeParse({
      provider: 's3',
      endpointUrl: 'https://s3.example.com',
      region: 'us-east-1',
      bucket: 'my-bucket',
      accessKeyId: 'AKIA/bad',
      secretAccessKey: 'SEC'
    }).success).toBe(false);

    const transport = new S3SyncTransport({
      config: {
        provider: 's3',
        endpointUrl: 'https://s3.example.com',
        region: 'us-east-1',
        bucket: 'my-bucket',
        prefix: 'yijing-sync/',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
        forcePathStyle: true
      },
      fetch: async () => new Response(
        '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok-1</NextContinuationToken></ListBucketResult>',
        { status: 200, headers: { 'content-type': 'application/xml' } }
      )
    });
    await expect(transport.listObjects('deltas/')).rejects.toThrow(/重复或空分页游标/);
  });

  it('backfills legacy manifest keyCheck via ifMatch on first attempt without wasted 412', async () => {
    clearDerivedKeyCache();
    const passphrase = 'legacy-keycheck-passphrase';
    const kdf = createPbkdf2Params(100000);
    const snapEnvelope = await encryptBlobEnvelope(
      {
        schemaVersion: 1,
        epoch: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
        tombstones: [],
        coveredDevices: {}
      },
      { passphrase, kdf, includeKdf: false }
    );
    const legacyManifest = {
      schemaVersion: 1,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      kdf,
      latestSnapshot: null,
      devices: {},
      updatedAt: '2026-01-01T00:00:00.000Z'
    };
    const objects = new Map<string, { body: string; etag: string }>([
      ['manifest.json', { body: JSON.stringify(legacyManifest), etag: '"etag-v1"' }]
    ]);
    const putOptionsSeen: CloudPutOptions[] = [];
    const store: CloudBlobStore = {
      targetKey: 'mem-legacy-manifest',
      async ensureLayout() {},
      async getObject(path): Promise<CloudGetResult | null> {
        const hit = objects.get(path);
        return hit ? { body: hit.body, etag: hit.etag } : null;
      },
      async putObject(path, body, options = {}): Promise<CloudPutResult> {
        putOptionsSeen.push(options);
        const cur = objects.get(path);
        if (options.ifNoneMatch === '*' && cur) throw new CloudPreconditionError('already exists');
        if (options.ifMatch && (!cur || cur.etag !== options.ifMatch)) throw new CloudPreconditionError('etag mismatch');
        const nextEtag = `"etag-v${putOptionsSeen.length + 1}"`;
        objects.set(path, { body: typeof body === 'string' ? body : new TextDecoder().decode(body), etag: nextEtag });
        return { etag: nextEtag };
      },
      async deleteObject(path) {
        objects.delete(path);
      },
      async listObjects(): Promise<CloudObjectEntry[]> {
        return [];
      }
    };

    const repo = new MemoryLocalRepository({ deviceId: 'dev-cas-1' });
    await repo.init();
    const engine = new CloudSyncEngine({
      repository: repo,
      store,
      passphrase,
      kdfIterations: 100000,
      maxCasRetries: 1
    });
    expect(snapEnvelope.version).toBe(1);
    const result = await engine.sync();
    expect(result.ok).toBe(true);
    expect(result.manifest.keyCheck).toBeDefined();
    expect(putOptionsSeen[0]?.ifMatch).toBe('"etag-v1"');
    expect(putOptionsSeen[0]?.ifNoneMatch).toBeUndefined();
    clearDerivedKeyCache();
  });

  it('supports re-entrant nested transaction() on Memory and matches cleared tombstone parity', async () => {
    const mem = new MemoryLocalRepository({ deviceId: 'dev-nest-mem' });
    await mem.init();
    await mem.transaction(async (outer) => {
      await outer.transaction(async (inner) => {
        await inner.upsertTombstone({
          entity: 'readings',
          key: 'r-1',
          deletedAt: '2026-01-01T00:00:00.000Z'
        });
      });
    });
    const tomb = await mem.getTombstone('readings', 'r-1');
    expect(tomb).not.toBeNull();
    expect('cleared' in (tomb ?? {})).toBe(false);
    expect(typeof IndexedDbLocalRepository).toBe('function');
  });

  it('retries 502 with truncated JSON body and prevents conflictDecision cross-bleed on bisection', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-srv-p1' });
    await repo.init();
    await repo.upsertStrategy({
      version: 1,
      name: 's1',
      isActive: true,
      config: structuredClone(DEFAULT_STRATEGY_CONFIG),
      changeSummary: '',
      rationale: '',
      evidenceChartIds: [],
      createdBy: 'u',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    await repo.upsertReading({
      chartId: 'c-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      mode: 'liuyao',
      method: 'coins',
      question: 'q1',
      categoryId: 'general',
      categoryName: '综合占问',
      benName: '乾为天',
      bianName: '',
      ruleSummary: '',
      strategyVersion: 1,
      chart: { chartId: 'c-1' }
    });
    await repo.upsertReading({
      chartId: 'c-2',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      mode: 'liuyao',
      method: 'coins',
      question: 'q2',
      categoryId: 'general',
      categoryName: '综合占问',
      benName: '坤为地',
      bianName: '',
      ruleSummary: '',
      strategyVersion: 1,
      chart: { chartId: 'c-2' }
    });

    const seenRequests: Array<{ readingIds: string[]; decisionKeys: string[] }> = [];
    let fail502Once = true;
    const engine = new ServerSyncEngine({
      repository: repo,
      serverUrl: 'http://127.0.0.1:8787',
      authToken: 'tok',
      maxRetries: 2,
      baseDelayMs: 1,
      sleep: async () => {},
      fetch: async (_url, init) => {
        if (fail502Once) {
          fail502Once = false;
          return new Response('{', { status: 502 });
        }
        const req = SyncPushPullRequestSchema.parse(JSON.parse(String(init?.body)));
        const readingIds = req.changes.readings.map((r) => r.chartId);
        const decisionKeys = req.conflictDecisions.map((d) => `${d.entity}:${d.key}`);
        seenRequests.push({ readingIds, decisionKeys });
        if (readingIds.length >= 2) {
          return new Response(JSON.stringify({ error: 'force bisect' }), { status: 400 });
        }
        return new Response(JSON.stringify({
          ok: true,
          protocolVersion: SYNC_PROTOCOL_VERSION,
          nextCursor: 10,
          serverTime: '2026-01-02T00:00:00.000Z',
          changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
          tombstones: [],
          report: {
            pushed: readingIds.length,
            pulled: 0,
            merged: 0,
            conflictCount: 0,
            unchangedCount: 0,
            idempotent: false,
            byEntity: {
              readings: { accepted: readingIds.length, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
            }
          },
          strategyDeployment: null
        }), { status: 200 });
      }
    });

    await engine.sync({
      conflictDecisions: [
        { entity: 'readings', key: 'c-1', decision: 'local' },
        { entity: 'readings', key: 'c-2', decision: 'local' }
      ]
    });

    const singleC1 = seenRequests.find((r) => r.readingIds.length === 1 && r.readingIds[0] === 'c-1');
    const singleC2 = seenRequests.find((r) => r.readingIds.length === 1 && r.readingIds[0] === 'c-2');
    expect(singleC1?.decisionKeys).toEqual(['readings:c-1']);
    expect(singleC2?.decisionKeys).toEqual(['readings:c-2']);
  });
});
