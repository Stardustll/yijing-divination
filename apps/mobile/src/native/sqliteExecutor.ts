import { Capacitor } from '@capacitor/core';
import {
  CapacitorSQLite,
  SQLiteConnection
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

/** Minimal `SQLiteConnection` surface used for SQLCipher secret and encryption bootstrap. */
export interface CapacitorSqliteConnectionLike {
  checkConnectionsConsistency(): Promise<{ result?: boolean }>;
  isConnection(database: string, readonly: boolean): Promise<{ result?: boolean }>;
  retrieveConnection(database: string, readonly: boolean): Promise<CapacitorSqliteHandle>;
  createConnection(
    database: string,
    encrypted: boolean,
    mode: string,
    version: number,
    readonly: boolean
  ): Promise<CapacitorSqliteHandle>;
  closeConnection(database: string, readonly: boolean): Promise<void>;
  isSecretStored(): Promise<{ result?: boolean }>;
  setEncryptionSecret(passphrase: string): Promise<void>;
  checkEncryptionSecret(passphrase: string): Promise<{ result?: boolean }>;
  isDatabaseEncrypted(database: string): Promise<{ result?: boolean }>;
}

/** Database encryption passphrase resolved directly or lazily from the secure vault. */
export type DatabaseEncryptionSecretProvider = string | (() => Promise<string>);

/** Configuration options for `CapacitorSqlExecutor`. */
export interface CapacitorSqlExecutorOptions {
  database?: string;
  encrypted?: boolean;
  mode?: 'no-encryption' | 'encryption' | 'decryption' | 'secret' | 'newsecret';
  version?: number;
  connection?: CapacitorSqliteHandle;
  sqliteConnection?: CapacitorSqliteConnectionLike;
  encryptionSecret?: DatabaseEncryptionSecretProvider;
}

/** Options for creating the mobile `LocalRepository` (native SQLite or browser preview fallback). */
export interface CreateMobileRepositoryOptions {
  ownerId?: string;
  deviceId?: string;
  database?: string;
  encrypted?: boolean;
  encryptionSecret?: DatabaseEncryptionSecretProvider;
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
  private readonly mode: 'no-encryption' | 'encryption' | 'decryption' | 'secret' | 'newsecret';
  private readonly version: number;
  private readonly injectedHandle?: CapacitorSqliteHandle;
  private readonly sqlite: CapacitorSqliteConnectionLike;
  private readonly encryptionSecret?: DatabaseEncryptionSecretProvider;
  private handle: CapacitorSqliteHandle | null = null;
  private openPromise: Promise<CapacitorSqliteHandle> | null = null;
  private txChain: Promise<unknown> = Promise.resolve();

  constructor(options: CapacitorSqlExecutorOptions = {}) {
    this.database = options.database ?? 'yijing_v2';
    this.encrypted = options.encrypted ?? true;
    this.mode = options.mode ?? (this.encrypted ? 'secret' : 'no-encryption');
    this.version = options.version ?? 1;
    this.injectedHandle = options.connection;
    this.encryptionSecret = options.encryptionSecret;
    this.sqlite = options.sqliteConnection ?? new SQLiteConnection(CapacitorSQLite);
  }

  /**
   * Ensure the SQLCipher passphrase is stored in the plugin secure store, verify it when
   * already present, and detect legacy plaintext databases for one-time encryption migration.
   *
   * @returns Connection mode to pass to `createConnection` (`secret` or legacy `encryption`).
   */
  private async prepareEncryptionMode(): Promise<string> {
    const secret =
      typeof this.encryptionSecret === 'function'
        ? await this.encryptionSecret()
        : this.encryptionSecret;
    if (!secret) {
      throw new Error('启用数据库加密时必须提供安全口令');
    }
    const stored = await this.sqlite.isSecretStored();
    if (!stored.result) {
      await this.sqlite.setEncryptionSecret(secret);
    } else {
      const matched = await this.sqlite.checkEncryptionSecret(secret);
      if (!matched.result) {
        throw new Error('数据库加密口令与已保存口令不一致，无法打开本地数据库');
      }
    }
    let legacyPlaintext = false;
    try {
      const state = await this.sqlite.isDatabaseEncrypted(this.database);
      legacyPlaintext = state.result === false;
    } catch (err) {
      if (!(err instanceof Error && /does not exist/i.test(err.message))) {
        throw err;
      }
    }
    return legacyPlaintext ? 'encryption' : this.mode;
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
        if (consistency.result && isConn.result) {
          const conn = await this.sqlite.retrieveConnection(this.database, false);
          await conn.open();
          db = conn;
        } else {
          const connectionMode = this.encrypted
            ? await this.prepareEncryptionMode()
            : 'no-encryption';
          const conn = await this.sqlite.createConnection(
            this.database,
            this.encrypted,
            connectionMode,
            this.version,
            false
          );
          await conn.open();
          db = conn;
        }
      }

      await db.query('PRAGMA journal_mode = WAL');
      await db.query('PRAGMA busy_timeout = 5000');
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

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.txChain.then(run, run);
    this.txChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async runQuery<T = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[]
  ): Promise<T[]> {
    const db = await this.open();
    const res = await db.query(sql, normalizeSqlParams(params));
    return (res.values ?? []) as T[];
  }

  private async runExecute(sql: string, params?: readonly SqlParam[]): Promise<SqlExecuteResult> {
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
   * Execute a read-only SQL query serialized against active transactions.
   *
   * @param sql Parameterized SQL query.
   * @param params Positional bind parameters.
   * @returns Result rows.
   */
  async query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[]
  ): Promise<T[]> {
    return this.enqueue(() => this.runQuery<T>(sql, params));
  }

  /**
   * Execute a mutating or DDL SQL statement serialized against active transactions.
   *
   * @param sql Parameterized SQL statement.
   * @param params Positional bind parameters.
   * @returns Affected row count and last insert rowid.
   */
  async execute(sql: string, params?: readonly SqlParam[]): Promise<SqlExecuteResult> {
    return this.enqueue(() => this.runExecute(sql, params));
  }

  /**
   * Execute an async unit of work inside a serialized top-level SQLite transaction (`BEGIN IMMEDIATE`).
   * Passes a transaction-scoped `SqlExecutor` that bypasses `txChain` and supports re-entrant calls.
   *
   * @param fn Transactional async callback receiving a transaction-scoped executor.
   * @returns Callback return value.
   */
  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const txExecutor: SqlExecutor = {
      query: <R = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]) =>
        this.runQuery<R>(sql, params),
      execute: (sql: string, params?: readonly SqlParam[]) => this.runExecute(sql, params),
      transaction: <R>(inner: (tx: SqlExecutor) => Promise<R>): Promise<R> => inner(txExecutor)
    };
    return this.enqueue(async () => {
      const db = await this.open();
      await db.execute('BEGIN IMMEDIATE;', false);
      try {
        const result = await fn(txExecutor);
        await db.execute('COMMIT;', false);
        return result;
      } catch (err) {
        await db.execute('ROLLBACK;', false).catch(() => {});
        throw err;
      }
    });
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
      encrypted: options.encrypted ?? true,
      encryptionSecret: options.encryptionSecret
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
