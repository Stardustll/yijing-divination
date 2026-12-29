import { describe, expect, it } from 'vitest';
import {
  SYNC_CHANGE_SET_LIMITS,
  SYNC_CHANGE_SET_TOTAL_LIMIT,
  SYNC_PREFLIGHT_KEY_LIMIT,
  SYNC_PROTOCOL_VERSION,
  SyncAiConfigPayloadSchema,
  SyncPreflightRequestSchema,
  SyncPreflightResponseSchema,
  SyncPushPullRequestSchema,
  type SyncAiConfigPayload,
  type SyncReadingPayload,
  type SyncInterpretationPayload,
  type SyncVerificationPayload
} from '@yijing/contracts';
import { CloudPreconditionError, type CloudBlobStore } from '../src/transports/cloud-types';
import { CloudSyncEngine } from '../src/transports/cloud-sync';
import { exportYijingArchive } from '../src/archive';
import { createPbkdf2Params, deriveAesGcmKey, encryptBlobEnvelope, sha256Hex } from '../src/crypto/e2ee';
import { canonicalJson, mergeSyncChanges } from '../src/merge';
import { MemoryLocalRepository } from '../src/repository/memory';
import { ServerSyncEngine, encodeSyncPushPullBatches } from '../src/transports/server-sync';
import { WebDavSyncTransport } from '../src/transports/webdav-sync';
import { S3SyncTransport } from '../src/transports/s3-sync';

function makeReading(chartId: string, overrides: Partial<SyncReadingPayload> = {}): SyncReadingPayload {
  return {
    chartId,
    createdAt: '2026-01-10T08:00:00.000Z',
    updatedAt: '2026-01-10T08:00:00.000Z',
    deletedAt: null,
    mode: 'liuyao',
    method: 'coins',
    question: `测试占问 ${chartId}`,
    categoryId: 'career',
    categoryName: '事业功名',
    benName: '乾为天',
    bianName: '天风姤',
    ruleSummary: '世爻旺相，动而化进。',
    strategyVersion: 1,
    chart: { chartId, lines: [9, 7, 7, 7, 7, 7] },
    ...overrides
  };
}

function makeVerification(chartId: string, overrides: Partial<SyncVerificationPayload> = {}): SyncVerificationPayload {
  return {
    chartId,
    outcome: 'accurate',
    accuracyScore: 5,
    timingMatch: 'exact',
    actualEvent: '顺利达成',
    feedbackTags: ['用神准确'],
    userNotes: '本地验卦',
    createdAt: '2026-01-11T09:00:00.000Z',
    updatedAt: '2026-01-11T09:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

function makeInterpretation(uid: string, chartId: string): SyncInterpretationPayload {
  return {
    clientUid: uid,
    chartId,
    role: 'assistant',
    content: '初爻发动。',
    providerName: 'DeepSeek',
    model: 'deepseek-chat',
    strategyVersion: 1,
    promptSnapshot: null,
    usage: null,
    createdAt: '2026-01-10T08:05:00.000Z'
  };
}

function makeAiConfig(name: string, overrides: Partial<SyncAiConfigPayload> = {}): SyncAiConfigPayload {
  return {
    name,
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test-secret',
    hasApiKey: true,
    model: 'deepseek-chat',
    contextWindow: 131072,
    reasoningEffort: 'auto',
    isActive: true,
    createdAt: '2026-01-05T10:00:00.000Z',
    updatedAt: '2026-01-05T10:00:00.000Z',
    deletedAt: null,
    ...overrides
  };
}

class MemoryCloudStore implements CloudBlobStore {
  readonly objects = new Map<string, { body: string; etag: string }>();
  private counter = 0;

  async ensureLayout(): Promise<void> {}

  async getObject(relativePath: string): Promise<{ body: string; etag: string | null } | null> {
    const found = this.objects.get(relativePath);
    return found ? { body: found.body, etag: found.etag } : null;
  }

  async putObject(
    relativePath: string,
    body: string | Uint8Array,
    options: { ifMatch?: string; ifNoneMatch?: string } = {}
  ): Promise<{ etag: string | null }> {
    const existing = this.objects.get(relativePath);
    if (options.ifNoneMatch === '*' && existing) {
      throw new CloudPreconditionError();
    }
    if (options.ifMatch && existing?.etag !== options.ifMatch) {
      throw new CloudPreconditionError();
    }
    const text = typeof body === 'string' ? body : new TextDecoder().decode(body);
    const etag = `"etag-${++this.counter}"`;
    this.objects.set(relativePath, { body: text, etag });
    return { etag };
  }

  async deleteObject(relativePath: string): Promise<void> {
    this.objects.delete(relativePath);
  }

  async listObjects(prefix: string): Promise<Array<{ path: string; etag?: string }>> {
    return [...this.objects.entries()]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, value]) => ({ path, etag: value.etag }));
  }
}

describe('@yijing/sync edge-case hardening regressions', () => {
  it('canonicalJson 安全处理 __proto__ 自有键且不污染原型链', () => {
    const malicious = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as Record<string, unknown>;
    expect(canonicalJson(malicious)).toBe('{"__proto__":{"polluted":true},"a":1}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(canonicalJson({ b: 1, a: [2, { z: 1, y: undefined }] })).toBe('{"a":[2,{"z":1}],"b":1}');
  });

  it('WebDAV / S3 传输层拒绝 ../ 路径穿越且不发起请求', async () => {
    const seen: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      seen.push(String(input));
      return new Response('{}', { status: 200 });
    };
    const webdav = new WebDavSyncTransport({
      config: {
        provider: 'webdav',
        endpointUrl: 'https://dav.example.com',
        basePath: '/yijing-sync',
        username: 'u',
        password: 'p'
      },
      fetch: fakeFetch
    });
    await expect(webdav.getObject('../escape')).rejects.toThrow(/非法 WebDAV 路径/);
    await expect(webdav.putObject('deltas/../escape', 'x')).rejects.toThrow(/非法 WebDAV 路径/);
    await expect(webdav.listObjects('..')).rejects.toThrow(/非法 WebDAV 路径/);

    const s3 = new S3SyncTransport({
      config: {
        provider: 's3',
        endpointUrl: 'https://s3.example.com',
        bucket: 'yijing-bucket',
        prefix: 'yijing-sync/',
        accessKeyId: 'AKIA_TEST',
        secretAccessKey: 'SECRET_TEST',
        region: 'auto',
        forcePathStyle: true
      },
      fetch: fakeFetch
    });
    await expect(s3.getObject('../escape')).rejects.toThrow(/非法 S3 路径/);
    await expect(s3.putObject('deltas/../../escape', 'x')).rejects.toThrow(/非法 S3 路径/);
    await expect(s3.listObjects('../')).rejects.toThrow(/非法 S3 路径/);
    expect(seen).toEqual([]);
  });

  it('分批发包时把冲突裁决携带到对应实体所在批次，并保持字节上限', () => {
    const big = '甲'.repeat(120);
    const readings = Array.from({ length: 6 }, (_, i) => makeReading(`r-${i}`, { ruleSummary: big }));
    const batches = encodeSyncPushPullBatches(
      {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        cursor: 0,
        deviceId: 'dev-1',
        changes: { readings, verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
        tombstones: [],
        conflictDecisions: [
          { entity: 'readings', key: 'r-5', decision: 'local' },
          { entity: 'readings', key: 'r-filtered-cloud', decision: 'cloud' }
        ],
        includeAiKeys: false
      },
      1400
    );
    expect(batches.length).toBeGreaterThan(1);
    const encoder = new TextEncoder();
    for (const batch of batches) {
      expect(encoder.encode(JSON.stringify(batch)).length).toBeLessThanOrEqual(1400);
      expect(SyncPushPullRequestSchema.safeParse(batch).success).toBe(true);
    }
    const batchWithR5 = batches.find((batch) => batch.changes.readings.some((reading) => reading.chartId === 'r-5'));
    expect(batchWithR5?.conflictDecisions).toEqual([{ entity: 'readings', key: 'r-5', decision: 'local' }]);
    expect(batches[0]?.conflictDecisions).toContainEqual({
      entity: 'readings',
      key: 'r-filtered-cloud',
      decision: 'cloud'
    });
  });

  it('raw SyncChangeSet 归档导出遵守 includeDeleted=false', async () => {
    const archive = await exportYijingArchive(
      {
        readings: [
          makeReading('gone', { deletedAt: '2026-01-11T00:00:00.000Z' }),
          makeReading('live')
        ],
        verifications: [
          makeVerification('gone', { deletedAt: '2026-01-11T00:00:00.000Z' }),
          makeVerification('live')
        ],
        interpretations: [],
        strategies: [],
        aiConfigs: [
          makeAiConfig('gone', { deletedAt: '2026-01-11T00:00:00.000Z' }),
          makeAiConfig('live')
        ]
      },
      { includeDeleted: false }
    );
    if (archive.encrypted) throw new Error('expected plaintext archive');
    expect(archive.data.readings.map((r) => r.chartId)).toEqual(['live']);
    expect(archive.data.verifications.map((v) => v.chartId)).toEqual(['live']);
    expect(archive.data.aiConfigs.map((c) => c.name)).toEqual(['live']);
  });

  it('墓碑冲突裁决 both 保留本地验卦与解卦副本', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-both-tomb' });
    await repo.init();
    await repo.upsertReading(makeReading('both-t', { updatedAt: '2026-01-01T00:00:00.000Z' }));
    await repo.upsertVerification(makeVerification('both-t', { userNotes: '本地验卦笔记' }));
    await repo.upsertInterpretation(makeInterpretation('uid-both-t', 'both-t'));

    const merged = await mergeSyncChanges(
      repo,
      { tombstones: [{ entity: 'readings', key: 'both-t', deletedAt: '2026-02-01T00:00:00.000Z' }] },
      {
        conflictDecisions: [{ entity: 'readings', key: 'both-t', decision: 'both' }],
        now: '2026-02-02T00:00:00.000Z'
      }
    );
    const dup = merged.duplicatedKeys.find((d) => d.entity === 'readings' && d.originalKey === 'both-t');
    expect(dup).toBeDefined();
    expect((await repo.getReading('both-t'))?.deletedAt).toBe('2026-02-01T00:00:00.000Z');
    expect((await repo.getReading(dup!.copyKey))?.chartId).toBe(dup!.copyKey);
    expect((await repo.getVerification(dup!.copyKey))?.userNotes).toBe('本地验卦笔记');
    expect((await repo.listInterpretations(dup!.copyKey)).length).toBe(1);
  });

  it('verification 墓碑先于 reading 墓碑且均为 both 时复用同一副本并清理原 key 脏队列', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-both-order' });
    await repo.init();
    await repo.upsertReading(makeReading('both-order', { updatedAt: '2026-01-01T00:00:00.000Z' }));
    await repo.upsertVerification(makeVerification('both-order', { userNotes: '本地验卦' }));
    await repo.upsertInterpretation(makeInterpretation('uid-both-order', 'both-order'));

    const merged = await mergeSyncChanges(
      repo,
      {
        tombstones: [
          { entity: 'verifications', key: 'both-order', deletedAt: '2026-02-01T00:00:00.000Z' },
          { entity: 'readings', key: 'both-order', deletedAt: '2026-02-01T00:00:00.000Z' }
        ]
      },
      {
        conflictDecisions: [
          { entity: 'verifications', key: 'both-order', decision: 'both' },
          { entity: 'readings', key: 'both-order', decision: 'both' }
        ],
        now: '2026-02-02T00:00:00.000Z'
      }
    );
    const verDup = merged.duplicatedKeys.find((d) => d.entity === 'verifications');
    const readDup = merged.duplicatedKeys.find((d) => d.entity === 'readings');
    expect(verDup).toBeDefined();
    expect(readDup).toBeDefined();
    expect(readDup!.copyKey).toBe(verDup!.copyKey);
    const copyKey = verDup!.copyKey;

    const allReadings = await repo.listReadings({ includeDeleted: true });
    expect(allReadings.map((r) => r.chartId).sort()).toEqual(['both-order', copyKey].sort());
    expect((await repo.getReading(copyKey))?.deletedAt).toBeNull();
    expect((await repo.getVerification(copyKey))?.userNotes).toBe('本地验卦');
    expect((await repo.getVerification(copyKey))?.deletedAt).toBeNull();
    expect((await repo.listInterpretations(copyKey)).map((i) => i.content)).toEqual(['初爻发动。']);
    expect((await repo.getReading('both-order'))?.deletedAt).toBe('2026-02-01T00:00:00.000Z');
    expect((await repo.getVerification('both-order'))?.deletedAt).toBe('2026-02-01T00:00:00.000Z');

    const dirtyIds = (await repo.listDirtyChanges()).map((entry) => `${entry.entity}:${entry.key}`);
    expect(dirtyIds).not.toContain('readings:both-order');
    expect(dirtyIds).not.toContain('verifications:both-order');
    expect(dirtyIds).not.toContain('interpretations:uid-both-order');
    expect(dirtyIds).toContain(`readings:${copyKey}`);
    expect(dirtyIds).toContain(`verifications:${copyKey}`);
    expect(dirtyIds.some((id) => id.startsWith('interpretations:') && id.endsWith(`-copy-${copyKey.slice(-6)}`))).toBe(true);
  });

  it('aiConfigs 墓碑 both 后清理原 key 脏队列并保留本地副本', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-aicfg-both' });
    await repo.init();
    await repo.upsertAiConfig(makeAiConfig('cfg-both', { updatedAt: '2026-01-06T00:00:00.000Z' }));

    const merged = await mergeSyncChanges(
      repo,
      { tombstones: [{ entity: 'aiConfigs', key: 'cfg-both', deletedAt: '2026-02-01T00:00:00.000Z' }] },
      {
        conflictDecisions: [{ entity: 'aiConfigs', key: 'cfg-both', decision: 'both' }],
        now: '2026-02-02T00:00:00.000Z'
      }
    );
    const dup = merged.duplicatedKeys.find((d) => d.entity === 'aiConfigs');
    expect(dup).toBeDefined();
    expect((await repo.getAiConfig('cfg-both'))?.deletedAt).toBe('2026-02-01T00:00:00.000Z');
    const copyCfg = await repo.getAiConfig(dup!.copyKey);
    expect(copyCfg?.deletedAt).toBeNull();
    expect(copyCfg?.isActive).toBe(false);
    expect(copyCfg?.model).toBe('deepseek-chat');
    const dirtyIds = (await repo.listDirtyChanges()).map((entry) => `${entry.entity}:${entry.key}`);
    expect(dirtyIds).not.toContain('aiConfigs:cfg-both');
    expect(dirtyIds).toContain(`aiConfigs:${dup!.copyKey}`);
  });

  it('远端 verification/aiConfigs 墓碑被接受后会清理本地脏队列', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-tomb-dirty' });
    await repo.init();
    await repo.upsertReading(makeReading('r1'));
    await repo.upsertVerification(makeVerification('r1'));
    await repo.upsertAiConfig(makeAiConfig('cfg-1'));
    await repo.clearDirtyChanges();
    await repo.upsertVerification(makeVerification('r1', { userNotes: '本地修改' }));
    await repo.upsertAiConfig(makeAiConfig('cfg-1', { model: 'local-model' }));

    await mergeSyncChanges(repo, {
      tombstones: [
        { entity: 'verifications', key: 'r1', deletedAt: '2026-02-12T00:00:00.000Z' },
        { entity: 'aiConfigs', key: 'cfg-1', deletedAt: '2026-02-12T00:00:00.000Z' }
      ]
    });
    expect(await repo.listDirtyChanges()).toEqual([]);
    expect((await repo.getVerification('r1'))?.deletedAt).toBe('2026-02-12T00:00:00.000Z');
    expect((await repo.getAiConfig('cfg-1'))?.deletedAt).toBe('2026-02-12T00:00:00.000Z');
  });

  it('云同步：缺失快照与非法设备标识会显式失败', async () => {
    const kdf = createPbkdf2Params(100000);
    const store = new MemoryCloudStore();
    const nowIso = '2026-03-01T00:00:00.000Z';
    store.objects.set('manifest.json', {
      etag: '"m1"',
      body: JSON.stringify({
        schemaVersion: 1,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        kdf,
        latestSnapshot: {
          id: 'snap-1',
          path: 'snapshots/missing.enc',
          baseSeq: 1,
          sha256: '0'.repeat(64),
          createdAt: nowIso
        },
        devices: {},
        updatedAt: nowIso
      })
    });
    const repo = new MemoryLocalRepository({ deviceId: 'dev-missing-snap' });
    await repo.init();
    const engine = new CloudSyncEngine({
      repository: repo,
      store,
      passphrase: 'correct horse battery staple',
      kdfIterations: 100000
    });
    await expect(engine.sync()).rejects.toThrow(/不存在/);

    const repoBad = new MemoryLocalRepository({ deviceId: 'dev-bad' });
    await repoBad.init();
    const badEngine = new CloudSyncEngine({
      repository: repoBad,
      store: new MemoryCloudStore(),
      passphrase: 'correct horse battery staple',
      kdfIterations: 100000,
      deviceId: '../escape'
    });
    await expect(badEngine.sync()).rejects.toThrow(/非法云同步设备标识/);
  });

  it('云同步：列表后对象因并发压缩消失时重新读取 manifest 并重试一次成功', async () => {
    const passphrase = 'correct horse battery staple';
    const kdf = createPbkdf2Params(100000);
    const key = await deriveAesGcmKey(passphrase, kdf);
    const nowIso = '2026-03-01T00:00:00.000Z';
    const snapPath = 'snapshots/snap-1-race.enc';
    const snapPlain = {
      schemaVersion: 1 as const,
      epoch: 1,
      createdAt: nowIso,
      changes: {
        readings: [makeReading('snap-race-reading')],
        verifications: [],
        interpretations: [],
        strategies: [],
        aiConfigs: []
      },
      tombstones: [],
      coveredDevices: { 'dev-a': 1 }
    };
    const snapEnvelope = await encryptBlobEnvelope(snapPlain, { key, aad: snapPath, includeKdf: false });
    const snapJson = JSON.stringify(snapEnvelope);
    const snapSha = await sha256Hex(snapJson);

    const oldManifest = {
      schemaVersion: 1,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      kdf,
      latestSnapshot: null,
      devices: {},
      updatedAt: nowIso
    };
    const newManifest = {
      schemaVersion: 1,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      kdf,
      latestSnapshot: {
        id: 'snap-1-race',
        path: snapPath,
        baseSeq: 1,
        sha256: snapSha,
        createdAt: nowIso,
        sizeBytes: new TextEncoder().encode(snapJson).byteLength
      },
      devices: {
        'dev-a': { lastSeq: 1, updatedAt: nowIso, deviceLabel: '设备 A' }
      },
      updatedAt: nowIso
    };

    let manifestReads = 0;
    let listCalls = 0;
    class RacyCompactionStore extends MemoryCloudStore {
      override async getObject(relativePath: string) {
        if (relativePath === 'manifest.json') {
          manifestReads += 1;
          return manifestReads === 1
            ? { body: JSON.stringify(oldManifest), etag: '"m-old"' }
            : { body: JSON.stringify(newManifest), etag: '"m-new"' };
        }
        return super.getObject(relativePath);
      }

      override async listObjects(prefix: string) {
        if (prefix === 'deltas/') {
          listCalls += 1;
          if (listCalls === 1) {
            // 模拟列目录后对象被并发压缩删除的陈旧条目
            return [{ path: 'deltas/dev-a-000001.enc' }];
          }
        }
        return super.listObjects(prefix);
      }
    }

    const store = new RacyCompactionStore();
    store.objects.set(snapPath, { body: snapJson, etag: '"snap-1"' });
    const repo = new MemoryLocalRepository({ deviceId: 'dev-race-reader' });
    await repo.init();
    const engine = new CloudSyncEngine({
      repository: repo,
      store,
      passphrase,
      kdfIterations: 100000,
      compactionThreshold: 10
    });
    const result = await engine.sync();
    expect(result.pulledSnapshot).toBe(true);
    expect(result.manifest.latestSnapshot?.baseSeq).toBe(1);
    expect((await repo.getReading('snap-race-reading'))?.chartId).toBe('snap-race-reading');
    expect(manifestReads).toBe(2);
    expect(listCalls).toBe(2);
  });

  it('云同步：重试后增量对象仍缺失或序号断层时给出明确可操作错误', async () => {
    const passphrase = 'correct horse battery staple';
    const kdf = createPbkdf2Params(100000);
    const nowIso = '2026-03-01T00:00:00.000Z';
    const manifest = {
      schemaVersion: 1,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      kdf,
      latestSnapshot: null,
      devices: {},
      updatedAt: nowIso
    };

    let missingManifestReads = 0;
    class AlwaysMissingDeltaStore extends MemoryCloudStore {
      override async getObject(relativePath: string) {
        if (relativePath === 'manifest.json') {
          missingManifestReads += 1;
        }
        return super.getObject(relativePath);
      }
      override async listObjects(prefix: string) {
        if (prefix === 'deltas/') {
          return [{ path: 'deltas/dev-a-000001.enc' }];
        }
        return super.listObjects(prefix);
      }
    }
    const missingStore = new AlwaysMissingDeltaStore();
    const missingRepo = new MemoryLocalRepository({ deviceId: 'dev-missing-delta' });
    await missingRepo.init();
    const missingEngine = new CloudSyncEngine({
      repository: missingRepo,
      store: missingStore,
      passphrase,
      kdfIterations: 100000
    });
    // manifest.json 本身由内存 store 直接提供，沿用固定内容
    missingStore.objects.set('manifest.json', { body: JSON.stringify(manifest), etag: '"m1"' });
    await expect(missingEngine.sync()).rejects.toThrow(/不存在.*已重新读取 manifest\.json 并重试一次/);
    expect(missingManifestReads).toBe(2);

    const key = await deriveAesGcmKey(passphrase, kdf);
    const gapPath = 'deltas/dev-a-000002.enc';
    const gapEnvelope = await encryptBlobEnvelope(
      {
        schemaVersion: 1,
        deviceId: 'dev-a',
        fromSeq: 1,
        toSeq: 2,
        createdAt: nowIso,
        changes: {
          readings: [makeReading('gap-reading')],
          verifications: [],
          interpretations: [],
          strategies: [],
          aiConfigs: []
        },
        tombstones: []
      },
      { key, aad: gapPath, includeKdf: false }
    );
    const gapStore = new MemoryCloudStore();
    gapStore.objects.set('manifest.json', { body: JSON.stringify(manifest), etag: '"m1"' });
    gapStore.objects.set(gapPath, { body: JSON.stringify(gapEnvelope), etag: '"g1"' });
    const gapRepo = new MemoryLocalRepository({ deviceId: 'dev-gap' });
    await gapRepo.init();
    const gapEngine = new CloudSyncEngine({
      repository: gapRepo,
      store: gapStore,
      passphrase,
      kdfIterations: 100000
    });
    await expect(gapEngine.sync()).rejects.toThrow(/序号不连续.*已重新读取 manifest\.json 并重试一次.*清理本机云同步水位/);
    expect(await gapRepo.getReading('gap-reading')).toBeNull();
  });

  it('同步契约限制请求数组与字符串体量，并校验 AI 配置 baseUrl 安全性', () => {
    const overTombstones = Array.from({ length: 20001 }, (_, i) => ({
      entity: 'readings' as const,
      key: `k-${i}`,
      deletedAt: '2026-01-01T00:00:00.000Z'
    }));
    expect(SyncPushPullRequestSchema.safeParse({
      cursor: 0,
      deviceId: 'dev-limits',
      changes: {},
      tombstones: overTombstones
    }).success).toBe(false);

    expect(SyncPushPullRequestSchema.safeParse({
      cursor: 0,
      deviceId: 'dev-limits',
      changes: {
        interpretations: [{
          clientUid: 'uid-big-content',
          chartId: 'c-1',
          role: 'assistant',
          content: 'x'.repeat(1_000_001),
          providerName: 'p',
          model: 'm',
          createdAt: '2026-01-01T00:00:00.000Z'
        }]
      }
    }).success).toBe(false);

    const baseConfig = {
      name: '测试渠道',
      provider: 'custom' as const,
      hasApiKey: false,
      model: 'm',
      contextWindow: 32768,
      reasoningEffort: 'auto' as const,
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    };
    for (const baseUrl of [
      'not-a-valid-url',
      'file:///etc/passwd',
      'https://user:pass@example.com/v1',
      'http://169.254.169.254/latest/meta-data'
    ]) {
      expect(SyncAiConfigPayloadSchema.safeParse({ ...baseConfig, baseUrl }).success).toBe(false);
    }
    expect(SyncAiConfigPayloadSchema.safeParse({ ...baseConfig, baseUrl: '' }).success).toBe(true);
    expect(SyncAiConfigPayloadSchema.safeParse({ ...baseConfig, baseUrl: 'https://api.deepseek.com/v1' }).success).toBe(true);
  });

  it('同步契约预检 key/冲突上限覆盖全量实体合计并保留边界拒绝', () => {
    expect(SYNC_CHANGE_SET_TOTAL_LIMIT).toBe(76000);
    expect(SYNC_PREFLIGHT_KEY_LIMIT).toBeGreaterThanOrEqual(SYNC_CHANGE_SET_TOTAL_LIMIT);

    const makeSummary = (entity: 'readings' | 'verifications' | 'interpretations' | 'strategies' | 'aiConfigs', index: number) => ({
      entity,
      key: `${entity}-${index}`,
      syncSeq: 0,
      updatedAt: '2026-01-01T00:00:00.000Z',
      contentHash: 'a'.repeat(64),
      deleted: false
    });
    const distributedKeys = [
      ...Array.from({ length: SYNC_CHANGE_SET_LIMITS.readings }, (_, i) => makeSummary('readings', i)),
      ...Array.from({ length: SYNC_CHANGE_SET_LIMITS.verifications }, (_, i) => makeSummary('verifications', i)),
      ...Array.from({ length: SYNC_CHANGE_SET_LIMITS.interpretations }, (_, i) => makeSummary('interpretations', i)),
      ...Array.from({ length: SYNC_CHANGE_SET_LIMITS.strategies }, (_, i) => makeSummary('strategies', i)),
      ...Array.from({ length: SYNC_CHANGE_SET_LIMITS.aiConfigs }, (_, i) => makeSummary('aiConfigs', i))
    ];
    expect(distributedKeys).toHaveLength(SYNC_CHANGE_SET_TOTAL_LIMIT);

    const preflight = SyncPreflightRequestSchema.safeParse({
      deviceId: 'dev-total-limit',
      cursor: 0,
      localKeys: distributedKeys
    });
    expect(preflight.success).toBe(true);

    const preflightResponse = SyncPreflightResponseSchema.safeParse({
      ok: true,
      protocolVersion: SYNC_PROTOCOL_VERSION,
      serverCursor: 0,
      serverTime: '2026-01-01T00:00:00.000Z',
      toPushCount: 0,
      toPullCount: 0,
      conflicts: [],
      cloudKeys: distributedKeys
    });
    expect(preflightResponse.success).toBe(true);

    const overLimitKeys = [
      ...distributedKeys,
      ...Array.from(
        { length: SYNC_PREFLIGHT_KEY_LIMIT - distributedKeys.length + 1 },
        (_, i) => makeSummary('readings', i)
      )
    ];
    expect(SyncPreflightRequestSchema.safeParse({
      deviceId: 'dev-total-limit',
      cursor: 0,
      localKeys: overLimitKeys
    }).success).toBe(false);
  });

  it('服务端同步：推送期间同键再次本地编辑不会被误清出脏队列', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-race' });
    await repo.init();
    await repo.upsertReading(makeReading('race-1', {
      question: '旧文本',
      updatedAt: '2026-01-10T08:00:00.000Z'
    }));

    let serverCursor = 0;
    const engine = new ServerSyncEngine({
      repository: repo,
      serverUrl: 'http://127.0.0.1:8787',
      fetch: async (_url, init) => {
        const req = SyncPushPullRequestSchema.parse(JSON.parse(String(init?.body)));
        serverCursor += req.changes.readings.length;
        await repo.upsertReading(makeReading('race-1', {
          question: '推送飞行中再次编辑',
          updatedAt: '2026-01-10T09:00:00.000Z'
        }));
        return new Response(JSON.stringify({
          ok: true,
          protocolVersion: 3,
          nextCursor: serverCursor,
          serverTime: '2026-02-06T00:00:00.000Z',
          changes: { readings: [], verifications: [], interpretations: [], strategies: [], aiConfigs: [] },
          tombstones: [],
          report: {
            pushed: req.changes.readings.length,
            pulled: 0,
            merged: req.changes.readings.length,
            conflictCount: 0,
            unchangedCount: 0,
            idempotent: false,
            byEntity: {
              readings: { accepted: req.changes.readings.length, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              verifications: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              interpretations: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              strategies: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 },
              aiConfigs: { accepted: 0, unchanged: 0, serverWins: 0, duplicated: 0, pulled: 0 }
            }
          },
          strategyDeployment: null
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    });

    await engine.sync();
    expect((await repo.getReading('race-1'))?.question).toBe('推送飞行中再次编辑');
    const dirty = await repo.listDirtyChanges();
    expect(dirty.map((entry) => `${entry.entity}:${entry.key}`)).toEqual(['readings:race-1']);
    expect(dirty[0]?.updatedAt).toBe('2026-01-10T09:00:00.000Z');
  });
});
