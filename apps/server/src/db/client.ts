/**
 * Node 24 zero-native-addon SQLite WAL + Drizzle ORM (`drizzle-orm/sqlite-proxy`) database client.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import { initializeKeyring, resetKeyringStatus, type KeyringStatus } from '../security/keyring.js';
import { decryptSecret, encryptSecret } from '../security/vault.js';
import {
  encryptLegacyPlaintextSecrets,
  runAutoV1ToV2Migration,
  type V1MigrationReport
} from './migrate-v1.js';
import * as schema from './schema/index.js';

export type DrizzleDb = SqliteRemoteDatabase<typeof schema>;

export const DEFAULT_OWNER = 'local';
export const GLOBAL_STRATEGY_OWNER = '__global_default__';
export const GLOBAL_AI_OWNER = '__global_ai__';

export interface DatabaseClientOptions {
  dbPath?: string;
  keyring?: boolean;
  masterKey?: string;
}

export interface DatabaseClient {
  dbPath: string;
  sqlite: DatabaseSync;
  drizzle: DrizzleDb;
  masterKey: string | undefined;
  keyringStatus: KeyringStatus;
  v1Migration: V1MigrationReport;
  legacyTempNotNull: boolean;
  nextTimestamp: () => string;
  nextSyncSeq: (ownerId: string) => number;
  getSyncHead: (ownerId: string) => number;
  runInTransaction: <T>(fn: () => T) => T;
  encrypt: (plaintext: string | null | undefined) => string;
  decrypt: (stored: string | null | undefined) => string;
  close: () => void;
}

export interface DefaultDbPathOptions {
  /** Module URL used as the starting point when locating the workspace root (defaults to current module). */
  moduleUrl?: string;
  /** Fallback working directory when no workspace/package marker can be found. */
  cwd?: string;
  /** Explicit env override; `null` or empty string forces the default-path branch. */
  envPath?: string | null;
}

function findAncestorDir(startDir: string, predicate: (dir: string) => boolean): string | null {
  let current = resolve(startDir);
  for (;;) {
    if (predicate(current)) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Resolve the default SQLite database path with stable behavior across source (`src/...`),
 * bundled dist (`apps/server/dist/main.js`), pnpm scripts from any cwd, and deployed
 * (`node dist/main.js` in Docker `/app`, where `YIJING_DB_PATH=/data/yijing.db` takes priority).
 *
 * Priority: explicit `YIJING_DB_PATH` > nearest workspace root (`pnpm-workspace.yaml`) from the
 * module location > nearest package root (`package.json`, e.g. deployed `/app`) > `<cwd>/data/yijing.db`.
 *
 * @param options Optional overrides for tests (module URL, cwd, env value).
 * @returns Database file path (env value may be relative or `':memory:'`).
 */
export function resolveDefaultDbPath(options: DefaultDbPathOptions = {}): string {
  const rawEnv = options.envPath !== undefined ? options.envPath : process.env.YIJING_DB_PATH;
  const envPath = String(rawEnv ?? '').trim();
  if (envPath) return envPath;

  const cwd = resolve(options.cwd || process.cwd());
  let moduleDir: string | null = null;
  try {
    const moduleUrl = new URL(options.moduleUrl || import.meta.url);
    if (moduleUrl.protocol === 'file:') moduleDir = dirname(fileURLToPath(moduleUrl));
  } catch {
    moduleDir = null;
  }

  if (moduleDir) {
    const workspaceRoot = findAncestorDir(moduleDir, (dir) => existsSync(join(dir, 'pnpm-workspace.yaml')));
    if (workspaceRoot) return join(workspaceRoot, 'data', 'yijing.db');
    const packageRoot = findAncestorDir(moduleDir, (dir) => existsSync(join(dir, 'package.json')));
    if (packageRoot) return join(packageRoot, 'data', 'yijing.db');
  }

  return join(cwd, 'data', 'yijing.db');
}

/**
 * Resolve default SQLite database file path (`YIJING_DB_PATH` or `<workspace root>/data/yijing.db`).
 *
 * @returns Absolute database file path or `':memory:'`.
 */
export function getDefaultDbPath(): string {
  return resolveDefaultDbPath();
}

function normalizeSqlParams(params: unknown[]): SQLInputValue[] {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p as SQLInputValue;
  });
}

/**
 * Open a SQLite WAL database via Node 24 built-in `node:sqlite` (`DatabaseSync`),
 * wire Drizzle ORM (`sqlite-proxy`), run automatic zero-CLI v1.4.3 -> v2 migration,
 * initialize the AES-256-GCM keyring, and encrypt any legacy plaintext secrets.
 *
 * @param options Database path, keyring toggle, and optional explicit master key.
 * @returns Fully initialized `DatabaseClient`.
 */
export function createDatabaseClient(options: DatabaseClientOptions = {}): DatabaseClient {
  const dbPath = options.dbPath || getDefaultDbPath();
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }

  const sqlite = new DatabaseSync(dbPath);
  let closed = false;
  let lastTimestampMs = 0;

  const nextTimestamp = (): string => {
    const now = Date.now();
    lastTimestampMs = now > lastTimestampMs ? now : lastTimestampMs + 1;
    return new Date(lastTimestampMs).toISOString();
  };

  let txDepth = 0;
  const runInTransaction = <T>(fn: () => T): T => {
    const isOuter = txDepth === 0;
    const savepointName = isOuter ? '' : `sp_${txDepth}`;
    if (isOuter) sqlite.exec('BEGIN IMMEDIATE');
    else sqlite.exec(`SAVEPOINT ${savepointName}`);
    txDepth += 1;
    try {
      const result = fn();
      if (isOuter) sqlite.exec('COMMIT');
      else sqlite.exec(`RELEASE SAVEPOINT ${savepointName}`);
      return result;
    } catch (err) {
      try {
        if (isOuter) {
          sqlite.exec('ROLLBACK');
        } else {
          sqlite.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          sqlite.exec(`RELEASE SAVEPOINT ${savepointName}`);
        }
      } catch {
        // Preserve original error.
      }
      throw err;
    } finally {
      txDepth -= 1;
    }
  };

  let v1Migration: V1MigrationReport;
  let masterKey: string | undefined;
  let keyringStatus: KeyringStatus = { active: false, source: 'none' };
  let legacyTempNotNull = false;

  try {
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    v1Migration = runAutoV1ToV2Migration(sqlite, dbPath, runInTransaction, nextTimestamp);

    if (options.keyring !== false) {
      const info = initializeKeyring({
        sqlite,
        runInTransaction,
        nextTimestamp,
        dbPath,
        masterKey: options.masterKey
      });
      masterKey = info.masterKey;
      keyringStatus = { active: info.active, source: info.source };
    } else {
      resetKeyringStatus();
      masterKey = options.masterKey?.trim() || process.env.YIJING_MASTER_KEY?.trim() || undefined;
      keyringStatus = { active: Boolean(masterKey), source: masterKey ? 'env' : 'none' };
    }

    v1Migration.secretsEncrypted = encryptLegacyPlaintextSecrets(sqlite, runInTransaction, masterKey);
    const aiCols = sqlite.prepare('PRAGMA table_info(ai_configs)').all() as Array<{ name: string; notnull: number }>;
    legacyTempNotNull = Boolean(aiCols.find((c) => c.name === 'temperature')?.notnull);
  } catch (err) {
    sqlite.close();
    throw err;
  }

  const drizzleDb = drizzle(
    async (sqlStr, params, method) => {
      const stmt = sqlite.prepare(sqlStr);
      const bound = normalizeSqlParams(params);
      if (method === 'run') {
        stmt.run(...bound);
        return { rows: [] };
      }
      stmt.setReturnArrays(true);
      if (method === 'get') {
        const row = stmt.get(...bound);
        return { rows: row as unknown as unknown[][] };
      }
      const rows = stmt.all(...bound) as unknown as unknown[][];
      return { rows };
    },
    { schema }
  );

  const nextSyncSeq = (ownerId: string): number => {
    const owner = ownerId || DEFAULT_OWNER;
    sqlite.prepare(`
      INSERT INTO sync_sequences (owner_id, last_seq) VALUES (?, 1)
      ON CONFLICT(owner_id) DO UPDATE SET last_seq = sync_sequences.last_seq + 1
    `).run(owner);
    const row = sqlite.prepare('SELECT last_seq FROM sync_sequences WHERE owner_id = ?').get(owner) as { last_seq: number };
    return Number(row.last_seq);
  };

  const getSyncHead = (ownerId: string): number => {
    const owner = ownerId || DEFAULT_OWNER;
    const row = sqlite.prepare('SELECT last_seq FROM sync_sequences WHERE owner_id = ?').get(owner) as
      | { last_seq: number }
      | undefined;
    return Number(row?.last_seq || 0);
  };

  return {
    dbPath,
    sqlite,
    drizzle: drizzleDb,
    masterKey,
    keyringStatus,
    v1Migration,
    legacyTempNotNull,
    nextTimestamp,
    nextSyncSeq,
    getSyncHead,
    runInTransaction,
    encrypt: (plaintext) => encryptSecret(plaintext, masterKey),
    decrypt: (stored) => decryptSecret(stored, masterKey),
    close: () => {
      if (closed) return;
      closed = true;
      try {
        sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        // Ignore checkpoint failures on closed/memory DB.
      }
      sqlite.close();
    }
  };
}
