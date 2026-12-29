// @vitest-environment node
import { DatabaseSync } from 'node:sqlite';
import type { SqlExecutor, SqlParam } from '@yijing/sync';
import { describe, expect, it } from 'vitest';
import { createMobileHost } from '../src/host/mobileHost';
import { createMobileSecureVault } from '../src/native/secureVault';

function createNodeSqliteExecutor(): {
  db: DatabaseSync;
  sqlLog: string[];
  executor: SqlExecutor;
} {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const sqlLog: string[] = [];
  let txDepth = 0;

  const executor: SqlExecutor = {
    query<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      sqlLog.push(sql);
      return db.prepare(sql).all(...params) as T[];
    },
    execute(sql: string, params: readonly SqlParam[] = []) {
      sqlLog.push(sql);
      if (params.length === 0 && /^\s*(?:CREATE|PRAGMA|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) {
        db.exec(sql);
        return { changes: 0 };
      }
      const res = db.prepare(sql).run(...params);
      return { changes: Number(res.changes ?? 0), lastInsertRowid: res.lastInsertRowid };
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      const outer = txDepth === 0;
      txDepth += 1;
      if (outer) db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        if (outer) db.exec('COMMIT');
        return result;
      } catch (err) {
        if (outer) db.exec('ROLLBACK');
        throw err;
      } finally {
        txDepth -= 1;
      }
    }
  };

  return { db, sqlLog, executor };
}

function isoAt(seconds: number, dayOffset = 0): string {
  return new Date(Date.UTC(2026, 0, 1 + dayOffset, 0, 0, seconds)).toISOString();
}

function chartIdOf(index: number): string {
  return `mchart-${String(index).padStart(4, '0')}`;
}

function insertReadingRow(db: DatabaseSync, index: number, includeMarker: boolean): void {
  const mode = index % 2 === 0 ? 'liuyao' : 'meihua';
  const categoryId = index % 3 === 0 ? 'health' : 'general';
  db.prepare(
    `INSERT INTO sync_readings (
      owner_id, chart_id, created_at, updated_at, deleted_at, cleared, sync_seq,
      mode, method, question, category_id, category_name, ben_name, bian_name,
      rule_summary, strategy_version, chart_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'local',
    chartIdOf(index),
    isoAt(index % 60),
    isoAt(index % 60),
    null,
    0,
    null,
    mode,
    mode === 'liuyao' ? 'coins' : 'numbers',
    `移动案例 ${index}${includeMarker ? ' 专有标记' : ''}`,
    categoryId,
    categoryId,
    '乾为天',
    '',
    `摘要 ${index}`,
    1,
    '{}'
  );
}

function insertVerificationRow(db: DatabaseSync, index: number): void {
  db.prepare(
    `INSERT INTO sync_verifications (
      owner_id, chart_id, outcome, accuracy_score, timing_match, actual_event,
      feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'local',
    chartIdOf(index),
    index % 10 === 0 ? 'accurate' : 'partial',
    4,
    'exact',
    `事件 ${index}`,
    '[]',
    '',
    isoAt(index % 60),
    isoAt(index % 60, 1),
    null,
    null
  );
}

function insertInterpretationRow(
  db: DatabaseSync,
  index: number,
  role: 'user' | 'assistant',
  suffix: string
): void {
  db.prepare(
    `INSERT INTO sync_interpretations (
      owner_id, client_uid, chart_id, role, content, provider_name, model,
      strategy_version, prompt_snapshot, usage_json, created_at, sync_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'local',
    `${chartIdOf(index)}-${suffix}`,
    chartIdOf(index),
    role,
    `正文 ${role} ${index}`,
    'test',
    'test-model',
    1,
    `prompt ${index}`,
    null,
    isoAt(index % 60),
    null
  );
}

async function createSeededMobileHost(count: number) {
  const { db, sqlLog, executor } = createNodeSqliteExecutor();
  const vault = createMobileSecureVault({ useMemoryOnly: true });
  const host = createMobileHost({ sqlExecutor: executor, vault, nativeHttp: false });
  await host.storage.listReadings();
  db.exec('BEGIN');
  try {
    for (let i = 0; i < count; i += 1) {
      insertReadingRow(db, i, i % 4 === 0);
      if (i % 5 === 0) insertVerificationRow(db, i);
      if (i % 3 === 1) insertInterpretationRow(db, i, 'assistant', `a${i % 10}`);
      else if (i % 3 === 2) {
        insertInterpretationRow(db, i, 'user', `u${i % 10}`);
        insertInterpretationRow(db, i, 'assistant', `a${i % 10}`);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { host, sqlLog };
}

describe('mobile host batch2 listReadings pushdown and analytics completeness', () => {
  it('pushes filters to SQL, loads turns only for the returned page, and preserves list structure', async () => {
    const { host, sqlLog } = await createSeededMobileHost(60);

    sqlLog.length = 0;
    const res = await host.storage.listReadings({
      mode: 'liuyao',
      category: 'general',
      search: '专有标记',
      limit: 3,
      offset: 1
    });

    const readingQueries = sqlLog.filter((sql) => /FROM sync_readings\b/.test(sql));
    expect(readingQueries.some((sql) => sql.includes('mode = ?') && sql.includes('category_id = ?'))).toBe(true);
    const interpretationQueries = sqlLog.filter((sql) => /FROM sync_interpretations\b/.test(sql));
    expect(interpretationQueries.length).toBe(3);
    expect(interpretationQueries.every((sql) => sql.includes('chart_id = ?'))).toBe(true);

    expect(res.total).toBe(10);
    expect(res.limit).toBe(3);
    expect(res.offset).toBe(1);
    expect(res.items.map((item) => item.chartId)).toEqual([
      'mchart-0052',
      'mchart-0044',
      'mchart-0040'
    ]);
    expect(res.items[0]).toMatchObject({
      interpretationCount: 1,
      hasAiInterpretation: true,
      followUpCount: 0,
      verification: null
    });
    expect(res.items[1]).toMatchObject({
      interpretationCount: 2,
      hasAiInterpretation: true,
      followUpCount: 1
    });
    expect(res.items[2]?.verification?.outcome).toBe('accurate');

    const boundary = await host.storage.listReadings({ search: 'mchart-0004 移动案例' });
    expect(boundary.total).toBe(1);
    expect(boundary.items[0]?.chartId).toBe('mchart-0004');
  });

  it('keeps followUp/outcome/sort totals exact and analytics complete beyond the legacy 500 cap', async () => {
    const { host } = await createSeededMobileHost(60);

    const withAi = await host.storage.listReadings({ followUp: 'with_ai', limit: 5, offset: 0 });
    expect(withAi.total).toBe(40);
    expect(withAi.items.map((item) => item.chartId)).toEqual([
      'mchart-0059',
      'mchart-0058',
      'mchart-0056',
      'mchart-0055',
      'mchart-0053'
    ]);
    const needsVerification = await host.storage.listReadings({ followUp: 'needs_verification' });
    expect(needsVerification.total).toBe(48);
    const verifiedDesc = await host.storage.listReadings({ sort: 'verified_desc', limit: 2 });
    expect(verifiedDesc.items.map((item) => item.chartId)).toEqual(['mchart-0055', 'mchart-0050']);
    const asc = await host.storage.listReadings({ sort: 'created_asc', limit: 2 });
    expect(asc.items.map((item) => item.chartId)).toEqual(['mchart-0000', 'mchart-0001']);

    const large = await createSeededMobileHost(520);
    const analytics = await large.host.storage.getAnalytics();
    expect(analytics.totalReadings).toBe(520);
    expect(analytics.verifiedCount).toBe(104);
  });
});
