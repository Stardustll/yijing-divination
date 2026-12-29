// @vitest-environment node
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { CapacitorSqlExecutor, type CapacitorSqliteHandle } from '../src/native/sqliteExecutor.js';

function createCapacitorHandle(): {
  handle: CapacitorSqliteHandle;
  db: DatabaseSync;
  log: string[];
  setFailRollback: (fail: boolean) => void;
} {
  const db = new DatabaseSync(':memory:');
  const log: string[] = [];
  let failRollback = false;

  const handle: CapacitorSqliteHandle = {
    async open() {},
    async close() {},
    async query(statement: string, values?: unknown[]) {
      log.push(`QUERY:${statement.trim()}`);
      return { values: db.prepare(statement).all(...((values ?? []) as SQLInputValue[])) as unknown[] };
    },
    async run(statement: string, values?: unknown[]) {
      log.push(`RUN:${statement.trim()}`);
      const res = db.prepare(statement).run(...((values ?? []) as SQLInputValue[]));
      return { changes: { changes: Number(res.changes), lastId: Number(res.lastInsertRowid) } };
    },
    async execute(statements: string) {
      const trimmed = statements.trim();
      log.push(`EXEC:${trimmed}`);
      if (failRollback && /^ROLLBACK/i.test(trimmed)) {
        throw new Error('rollback failed');
      }
      db.exec(statements);
      return { changes: { changes: 0, lastId: 0 } };
    }
  };

  return {
    handle,
    db,
    log,
    setFailRollback: (fail: boolean) => {
      failRollback = fail;
    }
  };
}

describe('Capacitor SQL executor transaction isolation', () => {
  it('sets PRAGMA busy_timeout = 5000 on open and serializes standalone query/execute behind active transaction', async () => {
    const { handle, db, log } = createCapacitorHandle();
    const executor = new CapacitorSqlExecutor({ connection: handle, encrypted: false });
    await executor.execute('CREATE TABLE items (id TEXT PRIMARY KEY, val TEXT NOT NULL)');
    expect(log).toContain('QUERY:PRAGMA busy_timeout = 5000');
    log.length = 0;

    let releaseTx!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTx = resolve;
    });

    const txPromise = executor.transaction(async (tx) => {
      await tx.execute('INSERT INTO items (id, val) VALUES (?, ?)', ['a', '1']);
      await tx.transaction?.(async (inner) => {
        if (!inner) throw new Error('expected inner tx executor');
        await inner.execute('INSERT INTO items (id, val) VALUES (?, ?)', ['b', '2']);
      });
      await gate;
      return await tx.query<{ id: string }>('SELECT id FROM items ORDER BY id');
    });

    let queryDone = false;
    let execDone = false;
    const standaloneQuery = executor
      .query<{ id: string }>('SELECT id FROM items ORDER BY id')
      .then((rows) => {
        queryDone = true;
        return rows;
      });
    const standaloneExec = executor
      .execute('INSERT INTO items (id, val) VALUES (?, ?)', ['c', '3'])
      .then((res) => {
        execDone = true;
        return res;
      });

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(queryDone).toBe(false);
    expect(execDone).toBe(false);

    releaseTx();
    const txRows = await txPromise;
    const queryRows = await standaloneQuery;
    await standaloneExec;

    expect(txRows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(queryRows.map((r) => r.id)).toEqual(['a', 'b']);

    const commitIdx = log.indexOf('EXEC:COMMIT;');
    expect(commitIdx).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('QUERY:SELECT id FROM items ORDER BY id', commitIdx)).toBeGreaterThan(commitIdx);
    expect(log.indexOf('RUN:INSERT INTO items (id, val) VALUES (?, ?)', commitIdx)).toBeGreaterThan(commitIdx);
    db.close();
  });

  it('holds standalone calls until ROLLBACK completes and observes rolled-back state', async () => {
    const { handle, db, log } = createCapacitorHandle();
    const executor = new CapacitorSqlExecutor({ connection: handle, encrypted: false });
    await executor.execute('CREATE TABLE items (id TEXT PRIMARY KEY)');
    log.length = 0;

    let releaseTx!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTx = resolve;
    });

    const failingTx = executor.transaction(async (tx) => {
      await tx.execute('INSERT INTO items (id) VALUES (?)', ['temp']);
      await gate;
      throw new Error('original mobile failure');
    });

    let followUpDone = false;
    const followUp = executor.query<{ id: string }>('SELECT id FROM items').then((rows) => {
      followUpDone = true;
      return rows;
    });

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(followUpDone).toBe(false);

    releaseTx();
    await expect(failingTx).rejects.toThrow('original mobile failure');
    const rows = await followUp;
    expect(rows).toEqual([]);
    const rollbackIdx = log.indexOf('EXEC:ROLLBACK;');
    expect(rollbackIdx).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('QUERY:SELECT id FROM items')).toBeGreaterThan(rollbackIdx);
    db.close();
  });

  it('preserves the original error if ROLLBACK itself fails', async () => {
    const { handle, db, log, setFailRollback } = createCapacitorHandle();
    const executor = new CapacitorSqlExecutor({ connection: handle, encrypted: false });
    await executor.execute('CREATE TABLE items (id TEXT PRIMARY KEY)');
    log.length = 0;
    setFailRollback(true);

    await expect(
      executor.transaction(async (tx) => {
        await tx.execute('INSERT INTO items (id) VALUES (?)', ['temp']);
        throw new Error('original mobile failure');
      })
    ).rejects.toThrow('original mobile failure');
    expect(log).toContain('EXEC:ROLLBACK;');
    db.close();
  });
});
