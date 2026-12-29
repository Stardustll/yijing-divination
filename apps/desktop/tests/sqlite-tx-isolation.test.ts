// @vitest-environment node
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { SqlParam } from '@yijing/sync';
import { createTauriSqlExecutor, type DbExecuteResult, type TauriBridge } from '../src/host/tauriBridge.js';

function createSqliteBridge(): {
  bridge: TauriBridge;
  db: DatabaseSync;
  log: string[];
  setFailRollback: (fail: boolean) => void;
} {
  const db = new DatabaseSync(':memory:');
  const log: string[] = [];
  let failRollback = false;
  const toParams = (params: readonly SqlParam[] = []): SQLInputValue[] =>
    params.map((value) => (value instanceof Uint8Array ? Array.from(value) : value) as SQLInputValue);

  const bridge = {
    runtime: 'tauri',
    async dbQuery<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]> {
      log.push(`QUERY:${sql.trim()}`);
      return db.prepare(sql).all(...toParams(params)) as T[];
    },
    async dbExecute(sql: string, params?: readonly SqlParam[]): Promise<DbExecuteResult> {
      const trimmed = sql.trim();
      log.push(`EXEC:${trimmed}`);
      if (failRollback && trimmed === 'ROLLBACK') {
        throw new Error('rollback failed');
      }
      const res = db.prepare(sql).run(...toParams(params));
      return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
    },
    async dbBatchTransaction() {
      return [] as DbExecuteResult[];
    }
  } as unknown as TauriBridge;

  return {
    bridge,
    db,
    log,
    setFailRollback: (fail: boolean) => {
      failRollback = fail;
    }
  };
}

describe('Tauri SQL executor transaction isolation', () => {
  it('serializes standalone query/execute behind an active transaction until COMMIT and supports re-entrant tx', async () => {
    const { bridge, db, log } = createSqliteBridge();
    const executor = createTauriSqlExecutor(bridge);
    await executor.execute('CREATE TABLE items (id TEXT PRIMARY KEY, val TEXT NOT NULL)');
    log.length = 0;

    let releaseTx!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTx = resolve;
    });

    const txPromise = executor.transaction!(async (tx) => {
      if (!tx) throw new Error('expected tx executor');
      await tx.execute('INSERT INTO items (id, val) VALUES (?, ?)', ['a', '1']);
      await tx.transaction?.(async (inner) => {
        if (!inner) throw new Error('expected inner tx executor');
        await inner.execute('INSERT INTO items (id, val) VALUES (?, ?)', ['b', '2']);
      });
      await gate;
      return await tx.query<{ id: string }>('SELECT id FROM items ORDER BY id');
    });

    let queryDone = false;
    let executeDone = false;
    const standaloneQuery = Promise.resolve(
      executor.query<{ id: string }>('SELECT id FROM items ORDER BY id')
    ).then((rows) => {
      queryDone = true;
      return rows;
    });
    const standaloneExec = Promise.resolve(
      executor.execute('INSERT INTO items (id, val) VALUES (?, ?)', ['c', '3'])
    ).then((res) => {
      executeDone = true;
      return res;
    });

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(queryDone).toBe(false);
    expect(executeDone).toBe(false);

    releaseTx();
    const txRows = await txPromise;
    const queryRows = await standaloneQuery;
    await standaloneExec;

    expect(txRows.map((r: { id: string }) => r.id)).toEqual(['a', 'b']);
    expect(queryRows.map((r: { id: string }) => r.id)).toEqual(['a', 'b']);

    const commitIdx = log.indexOf('EXEC:COMMIT');
    const standaloneQueryIdx = log.indexOf('QUERY:SELECT id FROM items ORDER BY id', commitIdx);
    const standaloneExecIdx = log.indexOf('EXEC:INSERT INTO items (id, val) VALUES (?, ?)', commitIdx);
    expect(commitIdx).toBeGreaterThanOrEqual(0);
    expect(standaloneQueryIdx).toBeGreaterThan(commitIdx);
    expect(standaloneExecIdx).toBeGreaterThan(commitIdx);
    db.close();
  });

  it('holds standalone calls until ROLLBACK completes and observes rolled-back state', async () => {
    const { bridge, db, log } = createSqliteBridge();
    const executor = createTauriSqlExecutor(bridge);
    await executor.execute('CREATE TABLE items (id TEXT PRIMARY KEY)');
    log.length = 0;

    let releaseTx!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTx = resolve;
    });

    const failingTx = executor.transaction!(async (tx) => {
      if (!tx) throw new Error('expected tx executor');
      await tx.execute('INSERT INTO items (id) VALUES (?)', ['temp']);
      await gate;
      throw new Error('original sql failure');
    });

    let followUpDone = false;
    const followUp = Promise.resolve(
      executor.query<{ id: string }>('SELECT id FROM items')
    ).then((rows) => {
      followUpDone = true;
      return rows;
    });

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(followUpDone).toBe(false);

    releaseTx();
    await expect(failingTx).rejects.toThrow('original sql failure');
    const rows = await followUp;
    expect(rows).toEqual([]);
    const rollbackIdx = log.indexOf('EXEC:ROLLBACK');
    expect(rollbackIdx).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('QUERY:SELECT id FROM items')).toBeGreaterThan(rollbackIdx);
    db.close();
  });

  it('preserves the original error if ROLLBACK itself fails', async () => {
    const { bridge, db, log, setFailRollback } = createSqliteBridge();
    const executor = createTauriSqlExecutor(bridge);
    await executor.execute('CREATE TABLE items (id TEXT PRIMARY KEY)');
    log.length = 0;
    setFailRollback(true);

    await expect(
      executor.transaction!(async (tx) => {
        if (!tx) throw new Error('expected tx executor');
        await tx.execute('INSERT INTO items (id) VALUES (?)', ['temp']);
        throw new Error('original sql failure');
      })
    ).rejects.toThrow('original sql failure');
    expect(log).toContain('EXEC:ROLLBACK');
    db.close();
  });
});
