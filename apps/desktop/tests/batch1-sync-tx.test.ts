// @vitest-environment node
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SqlLocalRepository, type LocalRepository, type SqlParam } from '@yijing/sync';
import { createTauriSqlExecutor, type DbExecuteResult, type TauriBridge } from '../src/host/tauriBridge.js';

function createSqliteBridge(): { bridge: TauriBridge; db: DatabaseSync; executedSql: string[] } {
  const db = new DatabaseSync(':memory:');
  const executedSql: string[] = [];
  const toParams = (params: readonly SqlParam[] = []): SQLInputValue[] =>
    params.map((value) => (value instanceof Uint8Array ? Array.from(value) : value) as SQLInputValue);
  const bridge = {
    runtime: 'tauri',
    async dbQuery<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]> {
      return db.prepare(sql).all(...toParams(params)) as T[];
    },
    async dbExecute(sql: string, params?: readonly SqlParam[]): Promise<DbExecuteResult> {
      executedSql.push(sql.trim());
      const res = db.prepare(sql).run(...toParams(params));
      return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
    },
    async dbBatchTransaction() {
      return [] as DbExecuteResult[];
    }
  } as unknown as TauriBridge;
  return { bridge, db, executedSql };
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

describe('Batch 1 Tauri SQL executor transaction serialization', () => {
  it('queues concurrent transactions so a later committed write survives an earlier rollback', async () => {
    const { bridge, db, executedSql } = createSqliteBridge();
    const executor = createTauriSqlExecutor(bridge);
    const repo = new SqlLocalRepository(executor, { ownerId: 'desktop-tx', deviceId: 'dev-desktop-tx' });
    await repo.init();

    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const first = repo.transaction(async () => {
      await gate;
      throw new Error('desktop tx1 boom');
    });
    const second = repo.transaction(async (txRepo: LocalRepository) => {
      await txRepo.upsertReading(reading('desktop-b'));
      return 'desktop-ok';
    });

    await Promise.resolve();
    let secondDone = false;
    void second.then(() => { secondDone = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(secondDone).toBe(false);
    releaseFirst();

    await expect(first).rejects.toThrow(/desktop tx1 boom/);
    await expect(second).resolves.toBe('desktop-ok');
    expect(await repo.getReading('desktop-b')).not.toBeNull();

    const beginIndexes = executedSql
      .map((sql, index) => (sql.startsWith('BEGIN') ? index : -1))
      .filter((index) => index >= 0);
    expect(beginIndexes.length).toBe(2);
    const rollbackIndex = executedSql.findIndex((sql) => sql === 'ROLLBACK');
    expect(rollbackIndex).toBeGreaterThanOrEqual(0);
    expect(beginIndexes[1]).toBeGreaterThan(rollbackIndex);
    db.close();
  });
});
