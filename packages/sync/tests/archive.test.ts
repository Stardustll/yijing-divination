import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY_CONFIG,
  EncryptedBlobEnvelopeSchema,
  SYNC_CHANGE_SET_LIMITS,
  SyncChangeSetSchema,
  YIJING_ARCHIVE_ENTITY_LIMITS,
  YijingArchivePayloadSchema,
  type SyncAiConfigPayload,
  type SyncInterpretationPayload,
  type SyncReadingPayload,
  type SyncStrategyPayload,
  type SyncVerificationPayload
} from '@yijing/contracts';
import {
  decodeYijingArchive,
  exportYijingArchive,
  importYijingArchive,
  MemoryLocalRepository
} from '../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const pkgRoot = resolve(__dirname, '..');

function makeSampleReading(chartId: string): SyncReadingPayload {
  return {
    chartId,
    createdAt: '2026-04-01T08:00:00.000Z',
    updatedAt: '2026-04-01T08:00:00.000Z',
    deletedAt: null,
    mode: 'zhouyi',
    method: 'dayan',
    question: '古筮测试归档问题',
    categoryId: 'general',
    categoryName: '综合占问',
    benName: '地天泰',
    bianName: '地泽临',
    ruleSummary: '小往大来，吉亨。',
    strategyVersion: 1,
    chart: { chartId, mode: 'zhouyi', lines: [7, 7, 9, 8, 8, 8] }
  };
}

function makeSampleVerification(chartId: string): SyncVerificationPayload {
  return {
    chartId,
    outcome: 'accurate',
    accuracyScore: 5,
    timingMatch: 'exact',
    actualEvent: '顺利达成',
    feedbackTags: ['象辞切事'],
    userNotes: '归档测试验卦',
    createdAt: '2026-04-02T08:00:00.000Z',
    updatedAt: '2026-04-02T08:00:00.000Z',
    deletedAt: null
  };
}

function makeSampleInterp(clientUid: string, chartId: string): SyncInterpretationPayload {
  return {
    clientUid,
    chartId,
    role: 'assistant',
    content: '泰卦九三无平不陂，守正待时。',
    providerName: 'Gemini',
    model: 'gemini-2.5-pro',
    strategyVersion: 1,
    promptSnapshot: null,
    usage: { totalTokens: 512 },
    createdAt: '2026-04-01T08:05:00.000Z'
  };
}

function makeSampleStrategy(): SyncStrategyPayload {
  return {
    version: 1,
    name: '正统基线策略 v1',
    isActive: true,
    config: structuredClone(DEFAULT_STRATEGY_CONFIG),
    changeSummary: '初始基线',
    rationale: '默认',
    evidenceChartIds: [],
    createdBy: 'system',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };
}

function makeSampleAiConfig(): SyncAiConfigPayload {
  return {
    name: 'MyGemini',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKey: 'AIza-secret-archive-key-777',
    hasApiKey: true,
    model: 'gemini-2.5-pro',
    contextWindow: 1048576,
    reasoningEffort: 'high',
    isActive: true,
    createdAt: '2026-04-01T07:00:00.000Z',
    updatedAt: '2026-04-01T07:00:00.000Z',
    deletedAt: null
  };
}

function collectFiles(dir: string, exts: readonly string[]): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => full.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe('.yijing v2 archive codec & v1.4.3 legacy compatibility', () => {
  it('round-trips plaintext .yijing v2 archives with scope filtering and SHA-256 checksum validation', async () => {
    const srcRepo = new MemoryLocalRepository({ deviceId: 'dev-export' });
    await srcRepo.init();
    await srcRepo.upsertStrategy(makeSampleStrategy());
    await srcRepo.upsertReading(makeSampleReading('arch-1'));
    await srcRepo.upsertVerification(makeSampleVerification('arch-1'));
    await srcRepo.upsertInterpretation(makeSampleInterp('uid-arch-1', 'arch-1'));
    await srcRepo.upsertAiConfig(makeSampleAiConfig());

    // Scope: readings only
    const readingsArchive = await exportYijingArchive(srcRepo, { scope: 'readings' });
    expect(readingsArchive.format).toBe('yijing-archive');
    expect(readingsArchive.encrypted).toBe(false);
    if (readingsArchive.encrypted) throw new Error('expected plaintext');
    expect(readingsArchive.data.readings.length).toBe(1);
    expect(readingsArchive.data.strategies.length).toBe(0);
    expect(readingsArchive.data.aiConfigs.length).toBe(0);

    // Scope: full without keys
    const fullNoKeys = await exportYijingArchive(srcRepo, { scope: 'full', includeAiKeys: false });
    if (fullNoKeys.encrypted) throw new Error('expected plaintext');
    expect(fullNoKeys.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(fullNoKeys.data.aiConfigs[0]?.apiKey).toBeUndefined();
    expect(fullNoKeys.data.aiConfigs[0]?.hasApiKey).toBe(true);

    // Import into clean repository
    const dstRepo = new MemoryLocalRepository({ deviceId: 'dev-import' });
    await dstRepo.init();
    const imported = await importYijingArchive(dstRepo, JSON.stringify(fullNoKeys));
    expect(imported.archive.kind).toBe('v2-plain');
    expect((await dstRepo.getReading('arch-1'))?.question).toBe('古筮测试归档问题');
    expect((await dstRepo.getVerification('arch-1'))?.outcome).toBe('accurate');
    expect((await dstRepo.listInterpretations('arch-1')).length).toBe(1);
    expect((await dstRepo.listStrategies()).length).toBe(1);
    expect((await dstRepo.getAiConfig('MyGemini'))?.hasApiKey).toBe(true);

    // Tampered plaintext fails SHA-256 integrity check
    const tampered = structuredClone(fullNoKeys);
    tampered.data.readings[0]!.question = '被篡改的问题';
    await expect(decodeYijingArchive(tampered)).rejects.toThrow(/SHA-256/);
  });

  it('round-trips AES-256-GCM encrypted .yijing v2 archives and rejects wrong passphrase', async () => {
    const srcRepo = new MemoryLocalRepository({ deviceId: 'dev-enc' });
    await srcRepo.init();
    await srcRepo.upsertReading(makeSampleReading('enc-1'));
    await srcRepo.upsertAiConfig(makeSampleAiConfig());

    const encrypted = await exportYijingArchive(srcRepo, {
      scope: 'full',
      includeAiKeys: true,
      passphrase: 'archive-strong-password',
      kdfIterations: 100000
    });
    expect(encrypted.format).toBe('yijing-archive-encrypted');
    expect(encrypted.encrypted).toBe(true);

    const raw = JSON.stringify(encrypted);
    expect(raw).not.toContain('古筮测试归档问题');
    expect(raw).not.toContain('AIza-secret-archive-key-777');

    await expect(
      decodeYijingArchive(raw, { passphrase: 'wrong-password' })
    ).rejects.toThrow(/解密失败/);

    // Tampering outer unencrypted scope must fail AAD verification
    const scopeTampered = structuredClone(encrypted);
    scopeTampered.scope = 'readings';
    await expect(
      decodeYijingArchive(scopeTampered, { passphrase: 'archive-strong-password' })
    ).rejects.toThrow(/AAD/);

    const dstRepo = new MemoryLocalRepository({ deviceId: 'dev-dec' });
    await dstRepo.init();
    const res = await importYijingArchive(dstRepo, raw, { passphrase: 'archive-strong-password' });
    expect(res.archive.kind).toBe('v2-encrypted');
    expect((await dstRepo.getReading('enc-1'))?.question).toBe('古筮测试归档问题');
    expect((await dstRepo.getAiConfig('MyGemini'))?.apiKey).toBe('AIza-secret-archive-key-777');
  });

  it('imports real v1.4.3 plaintext and web/backup-crypto.js encrypted backups cleanly', async () => {
    const legacyPlainPayload = {
      exportedAt: '2025-11-20T12:00:00.000Z',
      version: '1.0.0',
      ownerId: 'u_legacy_1',
      user: { id: 'u_legacy_1', username: 'laowang' },
      strategies: [
        {
          id: 7,
          version: 2,
          name: '旧版自定义策略 v2',
          isActive: true,
          config: structuredClone(DEFAULT_STRATEGY_CONFIG),
          changeSummary: '旧版微调',
          rationale: '历史经验',
          evidenceChartIds: ['legacy-chart-1'],
          createdBy: 'user',
          createdAt: '2025-11-01T00:00:00.000Z',
          updatedAt: '2025-11-01T00:00:00.000Z'
        }
      ],
      readings: [
        {
          chartId: 'legacy-chart-1',
          createdAt: '2025-11-10T09:00:00.000Z',
          updatedAt: '2025-11-10T09:00:00.000Z',
          mode: 'liuyao',
          method: 'coins',
          question: 'v1.4.3 旧版卦录问财',
          categoryId: 'wealth',
          categoryName: '求财经营',
          benName: '风天小畜',
          bianName: '风火家人',
          ruleSummary: '旧版规则摘要',
          strategyVersionId: 7,
          chart: { chartId: 'legacy-chart-1', mode: 'liuyao' }
        }
      ],
      verifications: [
        {
          chartId: 'legacy-chart-1',
          outcome: 'accurate',
          accuracyScore: 5,
          timingMatch: 'exact',
          actualEvent: '旧版已应验',
          feedbackTags: ['用神准确'],
          userNotes: '旧版验卦记录',
          createdAt: '2025-11-12T10:00:00.000Z',
          updatedAt: '2025-11-12T10:00:00.000Z'
        }
      ],
      interpretations: [
        {
          id: 42,
          chartId: 'legacy-chart-1',
          role: 'assistant',
          content: '旧版无 clientUid 的 AI 解卦内容',
          providerName: 'DeepSeek',
          model: 'deepseek-chat',
          strategyVersionId: 7,
          createdAt: '2025-11-10T09:05:00.000Z'
        }
      ],
      aiConfigs: [
        {
          id: 1,
          name: 'LegacyPersonal',
          provider: 'deepseek',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-****masked',
          hasApiKey: true,
          model: 'deepseek-chat',
          contextWindow: 65536,
          reasoningEffort: 'auto',
          isActive: true,
          createdAt: '2025-11-01T00:00:00.000Z',
          updatedAt: '2025-11-01T00:00:00.000Z'
        },
        {
          id: 2,
          name: 'GlobalAdminPool',
          provider: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '',
          hasApiKey: true,
          model: 'gpt-5',
          isGlobal: true,
          createdAt: '2025-11-01T00:00:00.000Z',
          updatedAt: '2025-11-01T00:00:00.000Z'
        }
      ]
    };

    // 1. Plaintext v1.4.3 backup import
    const repoPlain = new MemoryLocalRepository({ deviceId: 'dev-v1-plain' });
    await repoPlain.init();
    const resPlain = await importYijingArchive(repoPlain, legacyPlainPayload);
    expect(resPlain.archive.kind).toBe('legacy-v1-plain');
    expect((await repoPlain.getReading('legacy-chart-1'))?.strategyVersion).toBe(2);
    expect((await repoPlain.getVerification('legacy-chart-1'))?.actualEvent).toBe('旧版已应验');
    const interps = await repoPlain.listInterpretations('legacy-chart-1');
    expect(interps.length).toBe(1);
    expect(interps[0]?.clientUid).toBe('legacy-chart-1:assistant:2025-11-10T09:05:00.000Z:0');
    // Masked key must NOT be persisted as raw secret, and isGlobal config must be skipped
    expect((await repoPlain.getAiConfig('LegacyPersonal'))?.apiKey).toBeUndefined();
    expect(await repoPlain.getAiConfig('GlobalAdminPool')).toBeNull();

    // 2. Real v1.4.3 web/backup-crypto.js encrypted backup fixture import
    const encryptedV1Raw = readFileSync(
      join(__dirname, 'fixtures', 'legacy-v1.4.3-encrypted-backup.json'),
      'utf8'
    );
    const encryptedV1 = JSON.parse(encryptedV1Raw) as unknown;

    const repoEnc = new MemoryLocalRepository({ deviceId: 'dev-v1-enc' });
    await repoEnc.init();
    const resEnc = await importYijingArchive(repoEnc, encryptedV1Raw, {
      passphrase: 'legacy-v1-pass-2025'
    });
    expect(resEnc.archive.kind).toBe('legacy-v1-encrypted');
    expect((await repoEnc.getReading('legacy-chart-1'))?.question).toBe('v1.4.3 旧版卦录问财');
    expect((await repoEnc.listStrategies())[0]?.version).toBe(2);

    await expect(
      decodeYijingArchive(encryptedV1, { passphrase: 'bad-v1-pass' })
    ).rejects.toThrow(/密码错误/);
  });

  it('round-trips multi-megabyte encrypted archives and never throws RangeError on oversized Base64 fields', async () => {
    const bigPad = 'x'.repeat(36_000);
    const bigReadings = Array.from({ length: 100 }, (_, i) => ({
      ...makeSampleReading(`big-${i}`),
      chart: {
        chartId: `big-${i}`,
        mode: 'zhouyi',
        lines: [7, 7, 9, 8, 8, 8],
        archivedNote: bigPad
      }
    }));
    const passphrase = 'large-archive-strong-passphrase';
    const encrypted = await exportYijingArchive(
      {
        readings: bigReadings,
        verifications: [],
        interpretations: [],
        strategies: [],
        aiConfigs: []
      },
      { scope: 'full', passphrase, kdfIterations: 100000 }
    );
    if (!encrypted.encrypted) throw new Error('expected encrypted archive');
    expect(encrypted.envelope.ciphertext.length).toBeGreaterThanOrEqual(4_600_000);

    const raw = JSON.stringify(encrypted);
    const decoded = await decodeYijingArchive(raw, { passphrase });
    expect(decoded.kind).toBe('v2-encrypted');
    expect(decoded.data.readings).toHaveLength(100);
    expect(decoded.data.readings[0]?.chart.archivedNote).toBe(bigPad);

    const dstRepo = new MemoryLocalRepository({ deviceId: 'dev-big-archive-import' });
    await dstRepo.init();
    const imported = await importYijingArchive(dstRepo, raw, { passphrase });
    expect(imported.archive.kind).toBe('v2-encrypted');
    expect((await dstRepo.getReading('big-0'))?.chart.archivedNote).toBe(bigPad);
    expect((await dstRepo.getReading('big-99'))?.chart.archivedNote).toBe(bigPad);

    const validIv = 'AAAAAAAAAAAAAAAA';
    const validCiphertext = 'QUJDREVGR0hJSktMTU5PUFFS';
    const hugeCiphertext = EncryptedBlobEnvelopeSchema.safeParse({
      version: 1,
      cipher: { name: 'AES-GCM', iv: validIv },
      ciphertext: 'A'.repeat(16_000_000)
    });
    expect(hugeCiphertext.success).toBe(true);

    const hugeIv = EncryptedBlobEnvelopeSchema.safeParse({
      version: 1,
      cipher: { name: 'AES-GCM', iv: 'A'.repeat(4_500_000) },
      ciphertext: validCiphertext
    });
    expect(hugeIv.success).toBe(false);

    const hugeSalt = EncryptedBlobEnvelopeSchema.safeParse({
      version: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 100000, salt: 'A'.repeat(4_500_000) },
      cipher: { name: 'AES-GCM', iv: validIv },
      ciphertext: validCiphertext
    });
    expect(hugeSalt.success).toBe(false);

    const oldCrashThreshold = EncryptedBlobEnvelopeSchema.safeParse({
      version: 1,
      cipher: { name: 'AES-GCM', iv: validIv },
      ciphertext: 'A'.repeat(4_473_908)
    });
    expect(oldCrashThreshold.success).toBe(true);
  });

  it('uses wider independent archive limits so accounts with more than 10000 readings can export and decode archives', async () => {
    expect(YIJING_ARCHIVE_ENTITY_LIMITS.readings).toBeGreaterThan(SYNC_CHANGE_SET_LIMITS.readings);
    const readingCount = SYNC_CHANGE_SET_LIMITS.readings + 1;
    const bulkReadings = Array.from({ length: readingCount }, (_, i) => ({
      ...makeSampleReading(`bulk-${i}`),
      chart: { chartId: `bulk-${i}`, mode: 'zhouyi', lines: [7, 7, 7, 7, 7, 7] }
    }));
    expect(SyncChangeSetSchema.safeParse({ readings: bulkReadings }).success).toBe(false);
    expect(YijingArchivePayloadSchema.safeParse({ readings: bulkReadings }).success).toBe(true);

    const archive = await exportYijingArchive({
      readings: bulkReadings,
      verifications: [],
      interpretations: [],
      strategies: [],
      aiConfigs: []
    }, { scope: 'full' });
    expect(archive.encrypted).toBe(false);
    const raw = JSON.stringify(archive);
    const decoded = await decodeYijingArchive(raw);
    expect(decoded.kind).toBe('v2-plain');
    expect(decoded.data.readings).toHaveLength(readingCount);
  });

  it('enforces ZERO node:* runtime imports across packages/sync/src and built dist', () => {
    const srcFiles = collectFiles(join(pkgRoot, 'src'), ['.ts']);
    expect(srcFiles.length).toBeGreaterThan(0);

    const distFiles = collectFiles(join(pkgRoot, 'dist'), ['.js', '.mjs', '.d.ts']);
    const forbiddenRe = /\b(?:from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"](?:node:)?(?:fs|crypto|path|http|https|sqlite|buffer|stream|url|os|net|tls)['"]\s*\))/;

    for (const file of [...srcFiles, ...distFiles]) {
      const content = readFileSync(file, 'utf8');
      expect(content, `Forbidden Node-only import found in ${file}`).not.toMatch(forbiddenRe);
    }
  });
});
