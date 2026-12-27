import { Capacitor } from '@capacitor/core';
import {
  CapacitorSQLite,
  SQLiteConnection,
  type SQLiteDBConnection
} from '@capacitor-community/sqlite';
import {
  IndexedDbLocalRepository,
  MemoryLocalRepository,
  SqlLocalRepository,
  type LocalRepository,
  type SqlExecuteResult,
  type SqlExecutor,
  type SqlParam
} from '@yijing/sync';

/** Minimal database handle contract matching `@capacitor-community/sqlite` `SQLiteDBConnection`. */
export interface CapacitorSqliteHandle {
  open(): Promise<void>;
  close(): Promise<void>;
  query(statement: string, values?: unknown[]): Promise<{ values?: unknown[] }>;
  run(
    statement: string,
    values?: unknown[],
    transaction?: boolean
  ): Promise<{ changes?: { changes?: number; lastId?: number } }>;
  execute(
    statements: string,
    transaction?: boolean
  ): Promise<{ changes?: { changes?: number; lastId?: number } }>;
}

/** Configuration options for `CapacitorSqlExecutor`. */
export interface CapacitorSqlExecutorOptions {
  database?: string;
  encrypted?: boolean;
  mode?: 'no-encryption' | 'encryption' | 'secret' | 'newsecret';
  version?: number;
  connection?: CapacitorSqliteHandle;
  sqliteConnection?: SQLiteConnection;
}

/** Options for creating the mobile `LocalRepository` (native SQLite or browser preview fallback). */
export interface CreateMobileRepositoryOptions {
  ownerId?: string;
  deviceId?: string;
  database?: string;
  encrypted?: boolean;
  sqlExecutor?: SqlExecutor;
  forceNative?: boolean;
  dbNamePrefix?: string;
}

function normalizeSqlParams(params?: readonly SqlParam[]): unknown[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => (value instanceof Uint8Array ? Array.from(value) : value));
}

/**
 * `@yijing/sync` `SqlExecutor` backed by `@capacitor-community/sqlite` with WAL pragma
 * initialization and serialized transaction management (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`).
 */
export class CapacitorSqlExecutor implements SqlExecutor {
  private readonly database: string;
  private readonly encrypted: boolean;
  private readonly mode: 'no-encryption' | 'encryption' | 'secret' | 'newsecret';
  private readonly version: number;
  private readonly injectedHandle?: CapacitorSqliteHandle;
  private readonly sqlite: SQLiteConnection;
  private handle: CapacitorSqliteHandle | null = null;
  private openPromise: Promise<CapacitorSqliteHandle> | null = null;
  private txChain: Promise<unknown> = Promise.resolve();
  private txDepth = 0;

  constructor(options: CapacitorSqlExecutorOptions = {}) {
    this.database = options.database ?? 'yijing_v2';
    this.encrypted = options.encrypted ?? false;
    this.mode = options.mode ?? (this.encrypted ? 'secret' : 'no-encryption');
    this.version = options.version ?? 1;
    this.injectedHandle = options.connection;
    this.sqlite = options.sqliteConnection ?? new SQLiteConnection(CapacitorSQLite);
  }

  /**
   * Open (or reuse) the Capacitor SQLite connection and configure WAL journaling and foreign keys.
   *
   * @returns Opened SQLite database handle.
   */
  async open(): Promise<CapacitorSqliteHandle> {
    if (this.handle) return this.handle;
    if (this.openPromise) return this.openPromise;

    this.openPromise = (async () => {
      let db: CapacitorSqliteHandle;
      if (this.injectedHandle) {
        db = this.injectedHandle;
        await db.open();
      } else {
        const consistency = await this.sqlite.checkConnectionsConsistency();
        const isConn = await this.sqlite.isConnection(this.database, false);
        const conn: SQLiteDBConnection =
          consistency.result && isConn.result
            ? await this.sqlite.retrieveConnection(this.database, false)
            : await this.sqlite.createConnection(
                this.database,
                this.encrypted,
                this.mode,
                this.version,
                false
              );
        await conn.open();
        db = conn;
      }

      await db.query('PRAGMA journal_mode = WAL');
      await db.query('PRAGMA synchronous = NORMAL');
      await db.query('PRAGMA foreign_keys = ON');
      this.handle = db;
      return db;
    })().catch((err) => {
      this.openPromise = null;
      throw err;
    });

    return this.openPromise;
  }

  /**
   * Execute a read-only SQL query and return matching rows.
   *
   * @param sql Parameterized SQL query.
   * @param params Positional bind parameters.
   * @returns Result rows.
   */
  async query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[]
  ): Promise<T[]> {
    const db = await this.open();
    const res = await db.query(sql, normalizeSqlParams(params));
    return (res.values ?? []) as T[];
  }

  /**
   * Execute a mutating or DDL SQL statement without implicit nested plugin transactions.
   *
   * @param sql Parameterized SQL statement.
   * @param params Positional bind parameters.
   * @returns Affected row count and last insert rowid.
   */
  async execute(sql: string, params?: readonly SqlParam[]): Promise<SqlExecuteResult> {
    const db = await this.open();
    const bound = normalizeSqlParams(params);
    const res =
      bound.length === 0 && /^\s*(?:CREATE|PRAGMA|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)
        ? await db.execute(sql, false)
        : await db.run(sql, bound, false);
    return {
      changes: res.changes?.changes ?? 0,
      lastInsertRowid: res.changes?.lastId
    };
  }

  /**
   * Execute an async unit of work inside a serialized SQLite transaction (`BEGIN IMMEDIATE`).
   * Nested calls re-enter the active transaction cleanly.
   *
   * @param fn Transactional async callback.
   * @returns Callback return value.
   */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.txDepth > 0) {
      this.txDepth += 1;
      try {
        return await fn();
      } finally {
        this.txDepth -= 1;
      }
    }

    const runExclusive = async (): Promise<T> => {
      const db = await this.open();
      this.txDepth = 1;
      await db.execute('BEGIN IMMEDIATE;', false);
      try {
        const result = await fn();
        await db.execute('COMMIT;', false);
        return result;
      } catch (err) {
        await db.execute('ROLLBACK;', false).catch(() => undefined);
        throw err;
      } finally {
        this.txDepth = 0;
      }
    };

    const next = this.txChain.then(runExclusive, runExclusive);
    this.txChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  /**
   * Close the underlying native SQLite connection cleanly.
   */
  async close(): Promise<void> {
    if (!this.handle) return;
    const active = this.handle;
    this.handle = null;
    this.openPromise = null;
    if (this.injectedHandle) {
      await active.close();
      return;
    }
    await this.sqlite.closeConnection(this.database, false);
  }
}

/**
 * Create the mobile `LocalRepository`:
 * - Uses `SqlLocalRepository` over an explicit `SqlExecutor` or native `CapacitorSqlExecutor` inside Android/iOS shells;
 * - Falls back cleanly to `IndexedDbLocalRepository` in browser preview (or `MemoryLocalRepository` when IndexedDB is absent).
 *
 * @param options Repository owner, device ID, database name, or custom SQL executor.
 * @returns Initialized `LocalRepository` factory result plus backend tag.
 */
export function createMobileRepository(options: CreateMobileRepositoryOptions = {}): {
  repository: LocalRepository;
  backend: 'sqlite' | 'indexeddb' | 'memory';
} {
  if (options.sqlExecutor) {
    return {
      repository: new SqlLocalRepository(options.sqlExecutor, {
        ownerId: options.ownerId,
        deviceId: options.deviceId
      }),
      backend: 'sqlite'
    };
  }

  if (options.forceNative || Capacitor.isNativePlatform()) {
    const executor = new CapacitorSqlExecutor({
      database: options.database,
      encrypted: options.encrypted
    });
    return {
      repository: new SqlLocalRepository(executor, {
        ownerId: options.ownerId,
        deviceId: options.deviceId
      }),
      backend: 'sqlite'
    };
  }

  if (typeof globalThis.indexedDB !== 'undefined') {
    return {
      repository: new IndexedDbLocalRepository({
        ownerId: options.ownerId,
        deviceId: options.deviceId,
        dbNamePrefix: options.dbNamePrefix ?? 'yijing_mobile_preview'
      }),
      backend: 'indexeddb'
    };
  }

  return {
    repository: new MemoryLocalRepository({
      ownerId: options.ownerId,
      deviceId: options.deviceId
    }),
    backend: 'memory'
  };
}
