// @vitest-environment node
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SqlLocalRepository, type LocalRepository } from '@yijing/sync';
import {
  CapacitorSqlExecutor,
  type CapacitorSqliteHandle
} from '../src/native/sqliteExecutor.js';

function createCapacitorHandle(): { handle: CapacitorSqliteHandle; db: DatabaseSync; called: string[] } {
  const db = new DatabaseSync(':memory:');
  const called: string[] = [];
  const handle: CapacitorSqliteHandle = {
    async open() {},
    async close() {},
    async query(statement: string, values?: unknown[]) {
      called.push(statement.trim());
      return { values: db.prepare(statement).all(...((values ?? []) as SQLInputValue[])) as unknown[] };
    },
    async run(statement: string, values?: unknown[]) {
      called.push(statement.trim());
      const res = db.prepare(statement).run(...((values ?? []) as SQLInputValue[]));
      return { changes: { changes: Number(res.changes), lastId: Number(res.lastInsertRowid) } };
    },
    async execute(statements: string) {
      called.push(statements.trim());
      db.exec(statements);
      return { changes: { changes: 0, lastId: 0 } };
    }
  };
  return { handle, db, called };
}

function reading(chartId: string) {
  return {
    chartId,
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    deletedAt: null,
    mode: 'liuyao' as const,
    method: 'coins' as const,
    question: `question ${chartId}`,
    categoryId: 'general' as const,
    categoryName: '综合占问',
    benName: '乾为天',
    bianName: '',
    ruleSummary: 'summary',
    strategyVersion: 1,
    chart: { chartId }
  };
}

describe('Batch 1 Capacitor SQL executor transaction serialization', () => {
  it('queues concurrent transactions so a later committed write survives an earlier rollback', async () => {
    const { handle, db, called } = createCapacitorHandle();
    const executor = new CapacitorSqlExecutor({ connection: handle, encrypted: false });
    const repo = new SqlLocalRepository(executor, { ownerId: 'mobile-tx', deviceId: 'dev-mobile-tx' });
    await repo.init();

    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const first = repo.transaction(async () => {
      await gate;
      throw new Error('mobile tx1 boom');
    });
    const second = repo.transaction(async (txRepo: LocalRepository) => {
      await txRepo.upsertReading(reading('mobile-b'));
      return 'mobile-ok';
    });

    await Promise.resolve();
    let secondDone = false;
    void second.then(() => { secondDone = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(secondDone).toBe(false);
    releaseFirst();

    await expect(first).rejects.toThrow(/mobile tx1 boom/);
    await expect(second).resolves.toBe('mobile-ok');
    expect(await repo.getReading('mobile-b')).not.toBeNull();

    const beginIndexes = called
      .map((sql, index) => (/^BEGIN/i.test(sql) ? index : -1))
      .filter((index) => index >= 0);
    expect(beginIndexes.length).toBe(2);
    const rollbackIndex = called.findIndex((sql) => /^ROLLBACK/i.test(sql));
    expect(rollbackIndex).toBeGreaterThanOrEqual(0);
    expect(beginIndexes[1]).toBeGreaterThan(rollbackIndex);
    db.close();
  });
});
