/**
 * Automatic master-key keyring 100% compatible with v1.4.3 (`yijing-keyring-v1` + `.yijing-keyring.key`).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { setRuntimeMasterKey } from './vault.js';

const SETTING_KEY = 'yijing-keyring-v1';
const WRAP_SALT = 'yijing-keyring-wrap-v1';
const HOST_KEY_FILE = '.yijing-keyring.key';
const HOST_KEY_RE = /^[0-9a-f]{64}$/i;

export interface KeyringStatus {
  active: boolean;
  source: 'env' | 'keyring' | 'generated' | 'none';
}

let currentStatus: KeyringStatus = { active: false, source: 'none' };

function fingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function resolveHostKeyPath(dbPath: string): string | null {
  const configured = String(process.env.YIJING_KEY_FILE || '').trim();
  if (configured) return resolve(configured);
  if (dbPath === ':memory:') return null;
  return resolve(dirname(dbPath), HOST_KEY_FILE);
}

function readHostKey(filePath: string): string {
  const content = readFileSync(filePath, 'utf8').trim();
  if (!HOST_KEY_RE.test(content)) {
    throw new Error(`密钥环文件格式非法: ${filePath}`);
  }
  return content;
}

function ensureHostKey(filePath: string): string {
  if (existsSync(filePath)) return readHostKey(filePath);
  mkdirSync(dirname(filePath), { recursive: true });
  const hostKey = randomBytes(32).toString('hex');
  try {
    writeFileSync(filePath, `${hostKey}\n`, { mode: 0o600, flag: 'wx' });
    return hostKey;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') return readHostKey(filePath);
    throw err;
  }
}

function wrapMasterKey(masterKey: string, hostKey: string): string {
  const key = scryptSync(hostKey, WRAP_SALT, 32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(masterKey, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
}

function unwrapMasterKey(wrapped: string, hostKey: string): string {
  const parts = String(wrapped || '').split(':');
  if (parts.length !== 3) {
    throw new Error('密钥环密文格式非法');
  }
  const key = scryptSync(hostKey, WRAP_SALT, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[0]!, 'hex'));
  decipher.setAuthTag(Buffer.from(parts[1]!, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(parts[2]!, 'hex')), decipher.final()]).toString('utf8');
}

function readRecord(sqlite: DatabaseSync): { wrapped: string; fingerprint: string } | null {
  const row = sqlite.prepare('SELECT value_json FROM system_settings WHERE key = ?').get(SETTING_KEY) as
    | { value_json: string }
    | undefined;
  if (!row) return null;
  const parsed = JSON.parse(row.value_json) as { wrapped?: unknown; fingerprint?: unknown };
  if (!parsed || typeof parsed.wrapped !== 'string' || typeof parsed.fingerprint !== 'string') {
    throw new Error('密钥环记录格式非法');
  }
  return { wrapped: parsed.wrapped, fingerprint: parsed.fingerprint };
}

function writeRecord(
  sqlite: DatabaseSync,
  runInTransaction: <T>(fn: () => T) => T,
  nextTimestamp: () => string,
  record: { wrapped: string; fingerprint: string }
): void {
  runInTransaction(() => {
    const now = nextTimestamp();
    const value = JSON.stringify({ v: 1, algorithm: 'AES-256-GCM', ...record, createdAt: now });
    sqlite.prepare(`
      INSERT INTO system_settings (key, value_json, updated_by, updated_at)
      VALUES (?, ?, 'system', ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_by = 'system',
        updated_at = excluded.updated_at
    `).run(SETTING_KEY, value, now);
  });
}

function hasEncryptedAiKeys(sqlite: DatabaseSync): boolean {
  return Boolean(sqlite.prepare("SELECT 1 AS hit FROM ai_configs WHERE api_key LIKE 'enc:v1:%' LIMIT 1").get());
}

/**
 * Initialize or unlock the database vault master key (`env` > `keyring` > `generated`).
 * Guarantees compatibility with existing v1.4.3 encrypted databases and refuses fingerprint mismatches.
 *
 * @param deps SQLite handle, transaction runner, timestamp generator, database path, and optional explicit master key.
 * @returns Active keyring status plus resolved master key string.
 */
export function initializeKeyring(deps: {
  sqlite: DatabaseSync;
  runInTransaction: <T>(fn: () => T) => T;
  nextTimestamp: () => string;
  dbPath: string;
  masterKey?: string;
  updateGlobalState?: boolean;
}): KeyringStatus & { masterKey: string } {
  const { sqlite, runInTransaction, nextTimestamp, dbPath } = deps;
  const envKey = String(deps.masterKey ?? process.env.YIJING_MASTER_KEY ?? '').trim();
  const record = readRecord(sqlite);
  const hostKeyPath = resolveHostKeyPath(dbPath);
  let masterKey: string;
  let source: KeyringStatus['source'];

  if (envKey) {
    if (record && record.fingerprint !== fingerprint(envKey)) {
      throw new Error('YIJING_MASTER_KEY 与数据库密钥环指纹不一致，已拒绝启动以避免数据损坏');
    }
    masterKey = envKey;
    source = 'env';
    if (!record && hostKeyPath) {
      writeRecord(sqlite, runInTransaction, nextTimestamp, {
        wrapped: wrapMasterKey(masterKey, ensureHostKey(hostKeyPath)),
        fingerprint: fingerprint(masterKey)
      });
    }
  } else if (record) {
    if (!hostKeyPath) {
      throw new Error('内存数据库缺少密钥环宿主文件，请设置 YIJING_MASTER_KEY');
    }
    if (!existsSync(hostKeyPath)) {
      throw new Error(`缺少密钥环文件 ${hostKeyPath}；请从备份恢复，或设置原 YIJING_MASTER_KEY 启动`);
    }
    try {
      masterKey = unwrapMasterKey(record.wrapped, readHostKey(hostKeyPath));
    } catch {
      throw new Error(`密钥环解包失败：宿主密钥与数据库记录不匹配 (${hostKeyPath})`);
    }
    if (fingerprint(masterKey) !== record.fingerprint) {
      throw new Error('密钥环解包结果与指纹不一致，宿主密钥文件可能已被替换');
    }
    source = 'keyring';
  } else {
    if (hasEncryptedAiKeys(sqlite)) {
      throw new Error('检测到已加密的 AI Key，但缺少密钥环；请设置原 YIJING_MASTER_KEY 启动一次以完成迁移');
    }
    masterKey = randomBytes(32).toString('hex');
    source = 'generated';
    if (hostKeyPath) {
      writeRecord(sqlite, runInTransaction, nextTimestamp, {
        wrapped: wrapMasterKey(masterKey, ensureHostKey(hostKeyPath)),
        fingerprint: fingerprint(masterKey)
      });
    }
  }

  const status: KeyringStatus = { active: true, source };
  if (deps.updateGlobalState !== false) {
    setRuntimeMasterKey(masterKey);
    currentStatus = status;
  }
  return { ...status, masterKey };
}

/**
 * Reset the process-level keyring state.
 */
export function resetKeyringStatus(): void {
  setRuntimeMasterKey(null);
  currentStatus = {
    active: false,
    source: String(process.env.YIJING_MASTER_KEY || '').trim() ? 'env' : 'none'
  };
}

/**
 * Read the current process-level keyring status snapshot.
 *
 * @returns Active flag and key source.
 */
export function getKeyringStatus(): KeyringStatus {
  return { ...currentStatus };
}
