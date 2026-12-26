import { describe, expect, it } from 'vitest';
import type {
  SyncAiConfigPayload,
  SyncInterpretationPayload,
  SyncReadingPayload,
  SyncVerificationPayload
} from '@yijing/contracts';
import {
  CloudSyncEngine,
  decryptBlobEnvelope,
  encryptBlobEnvelope,
  MemoryLocalRepository,
  S3SyncTransport,
  signS3Request,
  WebDavSyncTransport
} from '../src/index.js';

interface StoredCloudItem {
  body: string;
  etag: string;
  lastModified: string;
}

function createMockWebDavServer(basePrefix = '/dav/yijing-sync') {
  const objects = new Map<string, StoredCloudItem>();
  const dirs = new Set<string>(['/dav']);
  let etagCounter = 0;
  let injectNextManifest412 = false;

  const normalize = (pathname: string) => decodeURIComponent(pathname).replace(/\/+$/, '') || '/';

  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const path = normalize(url.pathname);

    if (!headers.get('authorization')?.startsWith('Basic ')) {
      return new Response('Unauthorized', { status: 401 });
    }

    if (method === 'MKCOL') {
      if (dirs.has(path)) return new Response('', { status: 405 });
      dirs.add(path);
      return new Response('', { status: 201 });
    }

    if (method === 'GET') {
      const item = objects.get(path);
      if (!item) return new Response('Not Found', { status: 404 });
      return new Response(item.body, {
        status: 200,
        headers: { ETag: item.etag, 'Content-Type': 'application/json' }
      });
    }

    if (method === 'PUT') {
      const existing = objects.get(path);
      const ifMatch = headers.get('if-match');
      const ifNoneMatch = headers.get('if-none-match');
      if (injectNextManifest412 && path.endsWith('/manifest.json')) {
        injectNextManifest412 = false;
        return new Response('Precondition Failed', { status: 412 });
      }
      if (ifMatch && (!existing || existing.etag !== ifMatch)) {
        return new Response('Precondition Failed', { status: 412 });
      }
      if (ifNoneMatch === '*' && existing) {
        return new Response('Precondition Failed', { status: 412 });
      }
      const body = typeof init?.body === 'string'
        ? init.body
        : new TextDecoder().decode(init?.body as Uint8Array);
      etagCounter += 1;
      const etag = `"etag-${etagCounter}"`;
      objects.set(path, { body, etag, lastModified: new Date().toUTCString() });
      return new Response(null, { status: existing ? 204 : 201, headers: { ETag: etag } });
    }

    if (method === 'DELETE') {
      if (!objects.delete(path)) return new Response('Not Found', { status: 404 });
      return new Response(null, { status: 204 });
    }

    if (method === 'PROPFIND') {
      const prefixWithSlash = `${path}/`;
      const children = [...objects.entries()].filter(([k]) => k.startsWith(prefixWithSlash));
      const xmlItems = children.map(([k, v]) => `
        <d:response>
          <d:href>${k}</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>${v.etag}</d:getetag>
              <d:getcontentlength>${v.body.length}</d:getcontentlength>
              <d:getlastmodified>${v.lastModified}</d:getlastmodified>
            </d:prop>
          </d:propstat>
        </d:response>`).join('\n');
      return new Response(
        `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${xmlItems}</d:multistatus>`,
        { status: 207, headers: { 'Content-Type': 'application/xml' } }
      );
    }

    return new Response('Method Not Allowed', { status: 405 });
  };

  return {
    objects,
    basePrefix,
    fetch: fetchImpl,
    triggerNextManifest412: () => {
      injectNextManifest412 = true;
    }
  };
}

function createMockS3Server(bucket = 'yijing-bucket') {
  const objects = new Map<string, StoredCloudItem>();
  const signedAuthHeaders: string[] = [];
  let etagCounter = 0;
  let onManifestPutHook: (() => Promise<void>) | null = null;

  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization') ?? '';
    const amzDate = headers.get('x-amz-date') ?? '';
    const contentSha = headers.get('x-amz-content-sha256') ?? '';

    if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=') || !amzDate || !/^[a-f0-9]{64}$/.test(contentSha)) {
      return new Response('Invalid SigV4 Headers', { status: 403 });
    }
    signedAuthHeaders.push(auth);

    const pathSegments = url.pathname.replace(/^\/+/, '').split('/');
    if (pathSegments[0] !== bucket) {
      return new Response('NoSuchBucket', { status: 404 });
    }
    const key = pathSegments.slice(1).map((s) => decodeURIComponent(s)).join('/');

    if (method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const matched = [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b));
      const token = url.searchParams.get('continuation-token');
      const start = token ? Number(token) : 0;
      const pageSize = 2; // intentionally tiny to test ListObjectsV2 pagination!
      const slice = matched.slice(start, start + pageSize);
      const isTruncated = start + pageSize < matched.length;
      const contents = slice.map(([k, v]) => `
        <Contents>
          <Key>${k}</Key>
          <ETag>${v.etag}</ETag>
          <Size>${v.body.length}</Size>
          <LastModified>${v.lastModified}</LastModified>
        </Contents>`).join('\n');
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
        <ListBucketResult>
          <Name>${bucket}</Name>
          <IsTruncated>${isTruncated ? 'true' : 'false'}</IsTruncated>
          ${isTruncated ? `<NextContinuationToken>${start + pageSize}</NextContinuationToken>` : ''}
          ${contents}
        </ListBucketResult>`;
      return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
    }

    if (method === 'GET') {
      const item = objects.get(key);
      if (!item) return new Response('NoSuchKey', { status: 404 });
      return new Response(item.body, { status: 200, headers: { ETag: item.etag } });
    }

    if (method === 'PUT') {
      if (key.endsWith('manifest.json') && onManifestPutHook) {
        const hook = onManifestPutHook;
        onManifestPutHook = null;
        await hook();
      }
      const existing = objects.get(key);
      const ifMatch = headers.get('if-match');
      const ifNoneMatch = headers.get('if-none-match');
      if (ifMatch && (!existing || existing.etag !== ifMatch)) {
        return new Response('PreconditionFailed', { status: 412 });
      }
      if (ifNoneMatch === '*' && existing) {
        return new Response('PreconditionFailed', { status: 412 });
      }
      const body = typeof init?.body === 'string'
        ? init.body
        : new TextDecoder().decode(init?.body as Uint8Array);
      etagCounter += 1;
      const etag = `"s3-etag-${etagCounter}"`;
      objects.set(key, { body, etag, lastModified: new Date().toISOString() });
      return new Response('', { status: 200, headers: { ETag: etag } });
    }

    if (method === 'DELETE') {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }

    return new Response('Unsupported', { status: 400 });
  };

  return {
    objects,
    signedAuthHeaders,
    fetch: fetchImpl,
    setNextManifestRace: (hook: () => Promise<void>) => {
      onManifestPutHook = hook;
    }
  };
}

function makeReading(chartId: string, question: string, updatedAt: string): SyncReadingPayload {
  return {
    chartId,
    createdAt: updatedAt,
    updatedAt,
    deletedAt: null,
    mode: 'liuyao',
    method: 'coins',
    question,
    categoryId: 'career',
    categoryName: '事业功名',
    benName: '泽火革',
    bianName: '水火既济',
    ruleSummary: '秘密断语内容',
    strategyVersion: 1,
    chart: { chartId, secretMarker: 'SENSITIVE_CHART_FIELD' }
  };
}

function makeVerification(chartId: string, notes: string, updatedAt: string): SyncVerificationPayload {
  return {
    chartId,
    outcome: 'accurate',
    accuracyScore: 5,
    timingMatch: 'exact',
    actualEvent: '如期实现',
    feedbackTags: ['用神准确'],
    userNotes: notes,
    createdAt: updatedAt,
    updatedAt,
    deletedAt: null
  };
}

function makeInterp(clientUid: string, chartId: string, content: string, createdAt: string): SyncInterpretationPayload {
  return {
    clientUid,
    chartId,
    role: 'assistant',
    content,
    providerName: 'DeepSeek',
    model: 'deepseek-reasoner',
    strategyVersion: 1,
    promptSnapshot: null,
    usage: null,
    createdAt
  };
}

function makeAiConfig(name: string, apiKey: string, updatedAt: string): SyncAiConfigPayload {
  return {
    name,
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey,
    hasApiKey: true,
    model: 'deepseek-chat',
    contextWindow: 131072,
    reasoningEffort: 'auto',
    isActive: true,
    createdAt: updatedAt,
    updatedAt,
    deletedAt: null
  };
}

describe('E2EE crypto & AWS SigV4 signing', () => {
  it('round-trips AES-256-GCM envelope and rejects wrong passphrase, tampered ciphertext, and wrong AAD', async () => {
    const secret = { question: '高度私密占问', apiKey: 'sk-super-secret-999' };
    const envelope = await encryptBlobEnvelope(secret, {
      passphrase: 'correct-horse-battery',
      iterations: 100000,
      aad: 'deltas/dev-a-000001.enc'
    });

    const raw = JSON.stringify(envelope);
    expect(raw).not.toContain('高度私密占问');
    expect(raw).not.toContain('sk-super-secret-999');

    const decoded = await decryptBlobEnvelope<typeof secret>(envelope, {
      passphrase: 'correct-horse-battery',
      expectedAad: 'deltas/dev-a-000001.enc'
    });
    expect(decoded).toEqual(secret);

    await expect(
      decryptBlobEnvelope(envelope, { passphrase: 'wrong-passphrase' })
    ).rejects.toThrow(/解密失败/);

    await expect(
      decryptBlobEnvelope(envelope, { passphrase: 'correct-horse-battery', expectedAad: 'wrong-aad' })
    ).rejects.toThrow(/AAD/);

    const flippedFirstChar = envelope.ciphertext[0] === 'A' ? 'B' : 'A';
    const tampered = { ...envelope, ciphertext: `${flippedFirstChar}${envelope.ciphertext.slice(1)}` };
    await expect(
      decryptBlobEnvelope(tampered, { passphrase: 'correct-horse-battery' })
    ).rejects.toThrow(/SHA-256|解密失败/);
  });

  it('produces deterministic AWS SigV4 Authorization headers via Web Crypto', async () => {
    const signed = await signS3Request({
      method: 'GET',
      url: 'https://r2.example.com/my-bucket?prefix=yijing-sync%2F&list-type=2',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE123',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      date: new Date('2026-03-01T12:00:00.000Z')
    });
    expect(signed.headers['x-amz-date']).toBe('20260301T120000Z');
    expect(signed.headers['x-amz-content-sha256']).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(signed.headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123\/20260301\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/
    );
    expect(signed.canonicalRequest).toContain('list-type=2&prefix=yijing-sync%2F');
  });
});

describe('WebDAV & S3 E2EE multi-device CloudSyncEngine', () => {
  it('converges 2 concurrent devices over WebDAV with zero data loss, zero plaintext leakage, and wrong passphrase rejection', async () => {
    const dav = createMockWebDavServer();
    const passphrase = 'yijing-e2ee-strong-passphrase';
    const makeStore = () => new WebDavSyncTransport({
      config: {
        provider: 'webdav',
        endpointUrl: 'https://dav.example.com/dav',
        basePath: '/yijing-sync',
        username: 'alice',
        password: 'app-password-123'
      },
      fetch: dav.fetch
    });

    const repoA = new MemoryLocalRepository({ deviceId: 'dev-alpha' });
    const repoB = new MemoryLocalRepository({ deviceId: 'dev-beta' });
    await repoA.init();
    await repoB.init();

    // Device A bootstraps cloud
    await repoA.upsertReading(makeReading('r-shared', 'A 初始版本', '2026-03-01T08:00:00.000Z'));
    await repoA.upsertReading(makeReading('r-only-a', 'A 独有私密问题_ALPHA', '2026-03-01T08:01:00.000Z'));
    await repoA.upsertAiConfig(makeAiConfig('PrivateKeyCfg', 'sk-live-secret-99999', '2026-03-01T08:02:00.000Z'));
    await repoA.upsertInterpretation(makeInterp('uid-dup', 'r-shared', '共享解卦', '2026-03-01T08:03:00.000Z'));

    const engineA = new CloudSyncEngine({
      repository: repoA,
      store: makeStore(),
      passphrase,
      kdfIterations: 100000,
      compactionThreshold: 10
    });
    const engineB = new CloudSyncEngine({
      repository: repoB,
      store: makeStore(),
      passphrase,
      kdfIterations: 100000,
      compactionThreshold: 10
    });

    const resA1 = await engineA.sync();
    expect(resA1.pushedDeltaPath).toBe('deltas/dev-alpha-000001.enc');

    // Device B has concurrent local changes BEFORE pulling A
    await repoB.upsertReading(makeReading('r-shared', 'B 较新更新版', '2026-03-01T09:00:00.000Z'));
    await repoB.upsertReading(makeReading('r-only-b', 'B 独有私密问题_BETA', '2026-03-01T09:01:00.000Z'));
    await repoB.upsertVerification(makeVerification('r-only-b', 'B 验卦笔记_SECRET', '2026-03-01T09:02:00.000Z'));
    await repoB.upsertInterpretation(makeInterp('uid-dup', 'r-shared', '共享解卦', '2026-03-01T08:03:00.000Z'));

    // Trigger an HTTP 412 CAS collision on manifest update to verify retry
    dav.triggerNextManifest412();
    const resB1 = await engineB.sync();
    expect(resB1.pulledDeltas).toBe(1);
    expect(resB1.pushedDeltaPath).toBe('deltas/dev-beta-000001.enc');

    // Device A syncs again to pull B's changes
    const resA2 = await engineA.sync();
    expect(resA2.pulledDeltas).toBe(1);

    // Both devices must converge with zero data loss and deduplicated interpretations
    for (const repo of [repoA, repoB]) {
      const readings = await repo.listReadings();
      expect(readings.map((r) => r.chartId).sort()).toEqual(['r-only-a', 'r-only-b', 'r-shared']);
      expect((await repo.getReading('r-shared'))?.question).toBe('B 较新更新版');
      expect((await repo.getVerification('r-only-b'))?.userNotes).toBe('B 验卦笔记_SECRET');
      expect((await repo.getAiConfig('PrivateKeyCfg'))?.apiKey).toBe('sk-live-secret-99999');
      expect((await repo.listInterpretations('r-shared')).length).toBe(1);
    }

    // Verify ZERO plaintext leakage across ALL stored WebDAV blobs (including manifest.json)
    for (const [path, item] of dav.objects.entries()) {
      expect(item.body, `plaintext leaked in ${path}`).not.toContain('A 独有私密问题_ALPHA');
      expect(item.body, `plaintext leaked in ${path}`).not.toContain('B 独有私密问题_BETA');
      expect(item.body, `plaintext leaked in ${path}`).not.toContain('B 验卦笔记_SECRET');
      expect(item.body, `plaintext leaked in ${path}`).not.toContain('sk-live-secret-99999');
      expect(item.body, `plaintext leaked in ${path}`).not.toContain('SENSITIVE_CHART_FIELD');
    }

    // 3rd device with wrong passphrase MUST fail to decrypt
    const repoC = new MemoryLocalRepository({ deviceId: 'dev-charlie' });
    await repoC.init();
    const engineWrong = new CloudSyncEngine({
      repository: repoC,
      store: makeStore(),
      passphrase: 'completely-wrong-passphrase',
      kdfIterations: 100000
    });
    await expect(engineWrong.sync()).rejects.toThrow(/解密失败/);
  });

  it('syncs 2 devices over S3 SigV4 and compacts snapshots with ETag CAS race recovery', async () => {
    const s3 = createMockS3Server('yijing-bucket');
    const passphrase = 's3-e2ee-passphrase-2026';
    const makeStore = () => new S3SyncTransport({
      config: {
        provider: 's3',
        endpointUrl: 'https://r2.example.com',
        region: 'auto',
        bucket: 'yijing-bucket',
        prefix: 'yijing-sync/',
        accessKeyId: 'AKIA_TEST_KEY',
        secretAccessKey: 'SECRET_TEST_KEY_VALUE',
        forcePathStyle: true
      },
      fetch: s3.fetch
    });

    const repoA = new MemoryLocalRepository({ deviceId: 'dev-s3-a' });
    const repoB = new MemoryLocalRepository({ deviceId: 'dev-s3-b' });
    await repoA.init();
    await repoB.init();

    const engineA = new CloudSyncEngine({
      repository: repoA,
      store: makeStore(),
      passphrase,
      kdfIterations: 100000,
      compactionThreshold: 4
    });
    const engineB = new CloudSyncEngine({
      repository: repoB,
      store: makeStore(),
      passphrase,
      kdfIterations: 100000,
      compactionThreshold: 4
    });

    // Push 3 deltas across A and B (below threshold 4)
    await repoA.upsertReading(makeReading('s3-1', 'S3 卦一', '2026-03-02T01:00:00.000Z'));
    await engineA.sync();
    await repoB.upsertReading(makeReading('s3-2', 'S3 卦二', '2026-03-02T02:00:00.000Z'));
    await engineB.sync();
    await repoA.upsertReading(makeReading('s3-3', 'S3 卦三', '2026-03-02T03:00:00.000Z'));
    await engineA.sync();

    expect([...s3.objects.keys()].filter((k) => k.includes('/deltas/')).length).toBe(3);

    // Now on Device A's 4th delta (triggers compaction >= 4), simulate Device B winning a concurrent manifest update
    await repoA.upsertReading(makeReading('s3-4', 'S3 卦四', '2026-03-02T04:00:00.000Z'));
    await repoB.upsertReading(makeReading('s3-race-b', 'S3 并发竞态卦_B', '2026-03-02T04:05:00.000Z'));
    s3.setNextManifestRace(async () => {
      await engineB.sync();
    });

    const compactRes = await engineA.sync();
    // Either Device B won the concurrent compaction race (and A recovered via 412 CAS retry without deleting B's snapshot)
    // or Device A compacted after merging B's race delta; in both cases a valid snapshot exists and zero data is lost.
    expect(compactRes.snapshotRef?.path).toMatch(/^snapshots\/snap-1-.*\.enc$/);
    expect(s3.signedAuthHeaders.length).toBeGreaterThan(10);
    expect([...s3.objects.keys()].filter((k) => k.includes('/deltas/')).length).toBe(0);

    // Every single object in S3 must contain zero plaintext
    for (const [key, item] of s3.objects.entries()) {
      expect(item.body, `plaintext leaked in S3 ${key}`).not.toContain('S3 并发竞态卦_B');
      expect(item.body, `plaintext leaked in S3 ${key}`).not.toContain('SENSITIVE_CHART_FIELD');
    }

    // Fresh 3rd device must hydrate ALL 5 readings (including the race-winning s3-race-b!) straight from snapshot
    const repoC = new MemoryLocalRepository({ deviceId: 'dev-s3-c' });
    await repoC.init();
    const engineC = new CloudSyncEngine({
      repository: repoC,
      store: makeStore(),
      passphrase,
      kdfIterations: 100000
    });
    const hydrateRes = await engineC.sync();
    expect(hydrateRes.pulledSnapshot).toBe(true);
    expect(hydrateRes.pushedDeltaPath).toBeNull();
    const hydratedIds = (await repoC.listReadings()).map((r) => r.chartId).sort();
    expect(hydratedIds).toEqual(['s3-1', 's3-2', 's3-3', 's3-4', 's3-race-b']);

    // Also test explicit A-side compaction where B pushes a non-compacting delta during A's manifest CAS
    const engineBNoCompact = new CloudSyncEngine({
      repository: repoB,
      store: makeStore(),
      passphrase,
      kdfIterations: 100000,
      compactionThreshold: 100
    });
    for (let i = 5; i <= 8; i += 1) {
      await repoA.upsertReading(makeReading(`s3-${i}`, `S3 续增 ${i}`, `2026-03-02T05:0${i}:00.000Z`));
      if (i < 8) await engineA.sync();
    }
    await repoB.upsertReading(makeReading('s3-race-9', 'S3 二次竞态卦', '2026-03-02T05:10:00.000Z'));
    s3.setNextManifestRace(async () => {
      await engineBNoCompact.sync();
    });
    const compactRes2 = await engineA.sync();
    expect(compactRes2.compacted).toBe(true);
    expect(compactRes2.snapshotRef?.baseSeq).toBe(2);
    expect(compactRes2.compactedDeletedDeltas).toBeGreaterThanOrEqual(5);
    expect((await repoA.getReading('s3-race-9'))?.question).toBe('S3 二次竞态卦');
  });

  it('converges safely under simultaneous 2-device cold-start bootstrap on an empty cloud store', async () => {
    const s3 = createMockS3Server('yijing-cold');
    const passphrase = 'cold-start-shared-passphrase';
    const makeStore = () => new S3SyncTransport({
      config: {
        provider: 's3',
        endpointUrl: 'https://r2.example.com',
        region: 'auto',
        bucket: 'yijing-cold',
        prefix: 'yijing-sync/',
        accessKeyId: 'AKIA_COLD',
        secretAccessKey: 'SECRET_COLD',
        forcePathStyle: true
      },
      fetch: s3.fetch
    });

    const repoA = new MemoryLocalRepository({ deviceId: 'dev-cold-a' });
    const repoB = new MemoryLocalRepository({ deviceId: 'dev-cold-b' });
    await repoA.init();
    await repoB.init();
    await repoA.upsertReading(makeReading('cold-a', '冷启动设备 A 卦录', '2026-03-05T08:00:00.000Z'));
    await repoB.upsertReading(makeReading('cold-b', '冷启动设备 B 卦录', '2026-03-05T08:01:00.000Z'));

    const engineA = new CloudSyncEngine({
      repository: repoA,
      store: makeStore(),
      passphrase,
      kdfIterations: 100000
    });
    const engineB = new CloudSyncEngine({
      repository: repoB,
      store: makeStore(),
      passphrase,
      kdfIterations: 100000
    });

    // Deterministically force Device B to complete cold-start manifest bootstrap right before Device A's ifNoneMatch:'*' PUT
    s3.setNextManifestRace(async () => {
      await engineB.sync();
    });

    const resA = await engineA.sync();
    expect(resA.pushedDeltaPath).toBe('deltas/dev-cold-a-000001.enc');
    // Device A must adopt Device B's winning KDF salt and cleanly decrypt B's delta
    expect((await repoA.listReadings()).map((r) => r.chartId).sort()).toEqual(['cold-a', 'cold-b']);

    // Device B syncs again and must cleanly decrypt Device A's delta under the same shared KDF salt
    const resB2 = await engineB.sync();
    expect(resB2.pulledDeltas).toBe(1);
    expect((await repoB.listReadings()).map((r) => r.chartId).sort()).toEqual(['cold-a', 'cold-b']);
    expect(resA.manifest.kdf).toEqual(resB2.manifest.kdf);
  });
});
