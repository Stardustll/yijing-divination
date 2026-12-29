import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { SyncReadingPayload, SyncVerificationPayload } from '@yijing/contracts';
import {
  computeRecordContentHashSync,
  exportYijingArchive,
  MemoryLocalRepository,
  mergeSyncChanges,
  SqlLocalRepository,
  type SqlExecutor,
  type SqlParam
} from '../src/index.js';

function createNodeSqlExecutor(db: DatabaseSync): SqlExecutor {
  return {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      return db.prepare(sql).all(...params) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      const info = db.prepare(sql).run(...params);
      return { changes: Number(info.changes), lastInsertRowid: info.lastInsertRowid };
    }
  };
}

function makeReading(overrides: Partial<SyncReadingPayload> = {}): SyncReadingPayload {
  return {
    chartId: 'r-1',
    createdAt: '2026-05-10T08:00:00.000Z',
    updatedAt: '2026-05-10T08:00:00.000Z',
    deletedAt: null,
    mode: 'liuyao',
    method: 'coins',
    question: '测试',
    categoryId: 'general',
    categoryName: '综合占问',
    benName: '乾为天',
    bianName: '',
    ruleSummary: 'summary',
    strategyVersion: 1,
    chart: { chartId: 'r-1' },
    ...overrides
  };
}

function makeVerification(chartId: string, outcome: SyncVerificationPayload['outcome']): SyncVerificationPayload {
  return {
    chartId,
    outcome,
    accuracyScore: outcome === 'accurate' ? 5 : null,
    timingMatch: 'na',
    actualEvent: '',
    feedbackTags: [],
    userNotes: '',
    createdAt: '2026-05-11T08:00:00.000Z',
    updatedAt: '2026-05-11T08:00:00.000Z',
    deletedAt: null
  };
}

describe('Feature Batch 2 sync metadata, filters, merge & subset archive', () => {
  it('persists and filters starred, tags, date range, and dueRemindOnly identically on Memory and SQLite', async () => {
    const db = new DatabaseSync(':memory:');
    const repos = [
      new MemoryLocalRepository({ deviceId: 'dev-mem' }),
      new SqlLocalRepository(createNodeSqlExecutor(db), { deviceId: 'dev-sql' })
    ];
    try {
      for (const repo of repos) {
        await repo.init();
        await repo.upsertReading(makeReading({
          chartId: 'r-starred-due',
          createdAt: '2026-05-01T08:00:00.000Z',
          starred: true,
          tags: ['事业', '重点'],
          remindAt: '2020-01-01'
        }));
        await repo.upsertReading(makeReading({
          chartId: 'r-due-done',
          createdAt: '2026-05-15T08:00:00.000Z',
          starred: false,
          tags: ['感情'],
          remindAt: '2020-01-02'
        }));
        await repo.upsertVerification(makeVerification('r-due-done', 'accurate'));
        await repo.upsertReading(makeReading({
          chartId: 'r-future',
          createdAt: '2026-06-01T08:00:00.000Z',
          starred: false,
          tags: ['事业'],
          remindAt: '2099-12-31'
        }));

        expect((await repo.listReadings({ starred: true })).map((r) => r.chartId)).toEqual(['r-starred-due']);
        expect((await repo.listReadings({ starred: false })).map((r) => r.chartId)).toEqual(['r-future', 'r-due-done']);
        expect((await repo.listReadings({ tag: '事业' })).map((r) => r.chartId)).toEqual(['r-future', 'r-starred-due']);
        expect((await repo.listReadings({ from: '2026-05-10', to: '2026-05-31' })).map((r) => r.chartId)).toEqual(['r-due-done']);
        expect((await repo.listReadings({ dueRemindOnly: true })).map((r) => r.chartId)).toEqual(['r-starred-due']);
      }
    } finally {
      db.close();
    }
  });

  it('upgrades legacy sync_readings table missing starred/tags_json/remind_at columns idempotently', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE sync_readings (
          owner_id TEXT NOT NULL,
          chart_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT,
          cleared INTEGER NOT NULL DEFAULT 0,
          sync_seq INTEGER,
          mode TEXT NOT NULL,
          method TEXT NOT NULL,
          question TEXT NOT NULL,
          category_id TEXT NOT NULL,
          category_name TEXT NOT NULL,
          ben_name TEXT NOT NULL,
          bian_name TEXT NOT NULL,
          rule_summary TEXT NOT NULL,
          strategy_version INTEGER,
          chart_json TEXT NOT NULL,
          PRIMARY KEY (owner_id, chart_id)
        )
      `);
      const repo = new SqlLocalRepository(createNodeSqlExecutor(db), { deviceId: 'dev-upgrade' });
      await repo.init();
      await repo.init();
      const cols = db.prepare('PRAGMA table_info(sync_readings)').all() as Array<{ name: string }>;
      const names = cols.map((c) => c.name);
      expect(names).toContain('starred');
      expect(names).toContain('tags_json');
      expect(names).toContain('remind_at');
    } finally {
      db.close();
    }
  });

  it('includes starred/tags/remindAt in canonical hash and propagates edits via mergeSyncChanges', async () => {
    const base = makeReading({ chartId: 'm-1', starred: false, tags: [], remindAt: null });
    const updated = makeReading({
      chartId: 'm-1',
      starred: true,
      tags: ['复盘'],
      remindAt: '2026-12-31',
      updatedAt: '2026-05-12T08:00:00.000Z'
    });
    expect(computeRecordContentHashSync('readings', base as unknown as Record<string, unknown>))
      .not.toBe(computeRecordContentHashSync('readings', updated as unknown as Record<string, unknown>));

    const repo = new MemoryLocalRepository({ deviceId: 'dev-merge-meta' });
    await repo.init();
    await repo.upsertReading(base);
    const merged = await mergeSyncChanges(repo, {
      changes: { readings: [updated], verifications: [], interpretations: [], strategies: [], aiConfigs: [] }
    });
    expect(merged.report.byEntity.readings.accepted).toBe(1);
    expect(await repo.getReading('m-1')).toMatchObject({
      starred: true,
      tags: ['复盘'],
      remindAt: '2026-12-31'
    });
  });

  it('exports only selected chartIds from exportYijingArchive when chartIds filter is provided', async () => {
    const repo = new MemoryLocalRepository({ deviceId: 'dev-subset' });
    await repo.init();
    await repo.upsertReading(makeReading({ chartId: 'keep-1' }));
    await repo.upsertReading(makeReading({ chartId: 'drop-2' }));
    await repo.upsertVerification(makeVerification('keep-1', 'accurate'));
    await repo.upsertVerification(makeVerification('drop-2', 'partial'));
    await repo.upsertInterpretation({
      clientUid: 'u-1',
      chartId: 'keep-1',
      role: 'assistant',
      content: 'keep',
      providerName: 'p',
      model: 'm',
      promptSnapshot: null,
      usage: null,
      createdAt: '2026-05-10T08:01:00.000Z'
    });
    await repo.upsertInterpretation({
      clientUid: 'u-2',
      chartId: 'drop-2',
      role: 'assistant',
      content: 'drop',
      providerName: 'p',
      model: 'm',
      promptSnapshot: null,
      usage: null,
      createdAt: '2026-05-10T08:02:00.000Z'
    });

    const archive = await exportYijingArchive(repo, { scope: 'readings', chartIds: ['keep-1'] });
    if (archive.encrypted) throw new Error('expected plain archive');
    expect(archive.data.readings.map((r) => r.chartId)).toEqual(['keep-1']);
    expect(archive.data.verifications.map((v) => v.chartId)).toEqual(['keep-1']);
    expect(archive.data.interpretations.map((i) => i.chartId)).toEqual(['keep-1']);
  });
});
