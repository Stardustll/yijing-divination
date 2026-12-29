import { describe, expect, it } from 'vitest';
import {
  ListReadingsQuerySchema,
  ReadingRecordSchema,
  SyncPreflightConflictSchema,
  SyncReadingPayloadSchema,
  UpdateReadingMetaRequestSchema
} from '../src/index.js';

describe('Feature Batch 2 reading metadata contracts', () => {
  it('validates UpdateReadingMetaRequestSchema and ReadingRecord/SyncReading additive fields', () => {
    expect(UpdateReadingMetaRequestSchema.parse({
      starred: true,
      tags: ['事业', '重要'],
      remindAt: '2026-12-31'
    })).toEqual({
      starred: true,
      tags: ['事业', '重要'],
      remindAt: '2026-12-31'
    });
    expect(UpdateReadingMetaRequestSchema.safeParse({ remindAt: '2026/12/31' }).success).toBe(false);
    expect(UpdateReadingMetaRequestSchema.safeParse({ remindAt: null }).success).toBe(true);
    expect(UpdateReadingMetaRequestSchema.safeParse({
      tags: Array.from({ length: 13 }, (_, i) => `t${i}`)
    }).success).toBe(false);

    const record = ReadingRecordSchema.safeParse({
      chartId: 'YJ-20261229-001',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      mode: 'liuyao',
      method: 'coins',
      question: '求财',
      categoryId: 'wealth',
      categoryName: '求财',
      benName: '乾为天',
      bianName: '',
      ruleSummary: 'summary',
      strategyVersionId: 1,
      starred: true,
      tags: ['求财'],
      remindAt: '2027-01-15'
    });
    expect(record.success).toBe(true);

    const syncPayload = SyncReadingPayloadSchema.safeParse({
      chartId: 'YJ-20261229-001',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      deletedAt: null,
      mode: 'liuyao',
      method: 'coins',
      question: '求财',
      categoryId: 'wealth',
      categoryName: '求财',
      benName: '乾为天',
      bianName: '',
      ruleSummary: 'summary',
      starred: true,
      tags: ['求财'],
      remindAt: null,
      chart: {}
    });
    expect(syncPayload.success).toBe(true);
  });

  it('safely parses boolean query strings so starred=false and dueRemindOnly=false stay false', () => {
    expect(ListReadingsQuerySchema.parse({ starred: 'false', dueRemindOnly: 'false' })).toMatchObject({
      starred: false,
      dueRemindOnly: false
    });
    expect(ListReadingsQuerySchema.parse({ starred: 'true', dueRemindOnly: '1' })).toMatchObject({
      starred: true,
      dueRemindOnly: true
    });
    expect(ListReadingsQuerySchema.parse({ starred: '', dueRemindOnly: undefined }).starred).toBeUndefined();
    expect(ListReadingsQuerySchema.parse({ tag: '事业', from: '2026-01-01', to: '2026-12-31' })).toMatchObject({
      tag: '事业',
      from: '2026-01-01',
      to: '2026-12-31'
    });
    expect(ListReadingsQuerySchema.safeParse({ from: 'invalid-date' }).success).toBe(false);
  });

  it('validates optional SyncPreflightConflictSchema localPreview/cloudPreview bounds', () => {
    const summary = {
      entity: 'readings' as const,
      key: 'YJ-1',
      syncSeq: 1,
      updatedAt: '2026-12-29T00:00:00.000Z',
      contentHash: 'a'.repeat(64),
      deleted: false
    };
    expect(SyncPreflightConflictSchema.safeParse({
      entity: 'readings',
      key: 'YJ-1',
      local: summary,
      cloud: summary,
      localPreview: { 占问: '本地占问' },
      cloudPreview: { 占问: '云端占问' }
    }).success).toBe(true);

    const tooManyKeys = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${i}`, 'v']));
    expect(SyncPreflightConflictSchema.safeParse({
      entity: 'readings',
      key: 'YJ-1',
      local: summary,
      cloud: summary,
      cloudPreview: tooManyKeys
    }).success).toBe(false);

    expect(SyncPreflightConflictSchema.safeParse({
      entity: 'readings',
      key: 'YJ-1',
      local: summary,
      cloud: summary,
      localPreview: { 占问: 'x'.repeat(301) }
    }).success).toBe(false);
  });
});
