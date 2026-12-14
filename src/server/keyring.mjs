import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setRuntimeMasterKey } from './crypto-vault.mjs';

const SETTING_KEY = ['yijing', 'keyring', 'v1'].join('-');
const WRAP_SALT = 'yijing-keyring-wrap-v1';
const HOST_KEY_FILE = '.yijing-keyring.key';
const HOST_KEY_RE = /^[0-9a-f]{64}$/i;

let currentStatus = { active: false, source: 'none' };

/**
 * 计算主密钥指纹（SHA-256 前 16 位十六进制），用于检测密钥不匹配。
 *
 * @param {string} key 主密钥
 * @returns {string} 指纹
 */
function fingerprint(key) {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/**
 * 解析宿主密钥文件路径：优先 YIJING_KEY_FILE，否则放在数据库同目录。
 *
 * @param {string} dbPath 数据库路径
 * @returns {string|null} 绝对路径；内存库返回 null
 */
function resolveHostKeyPath(dbPath) {
  const configured = String(process.env.YIJING_KEY_FILE || '').trim();
  if (configured) return resolve(configured);
  if (dbPath === ':memory:') return null;
  return resolve(dirname(dbPath), HOST_KEY_FILE);
}

/**
 * 读取并校验宿主密钥文件（32 字节十六进制）。
 *
 * @param {string} filePath 文件路径
 * @returns {string} 宿主密钥
 */
function readHostKey(filePath) {
  const content = readFileSync(filePath, 'utf8').trim();
  if (!HOST_KEY_RE.test(content)) {
    throw new Error(`密钥环文件格式非法: ${filePath}`);
  }
  return content;
}

/**
 * 读取宿主密钥；不存在时生成 32 字节随机密钥并以 0600 权限落盘。
 *
 * @param {string} filePath 文件路径
 * @returns {string} 宿主密钥
 */
function ensureHostKey(filePath) {
  if (existsSync(filePath)) return readHostKey(filePath);
  mkdirSync(dirname(filePath), { recursive: true });
  const hostKey = randomBytes(32).toString('hex');
  try {
    writeFileSync(filePath, `${hostKey}\n`, { mode: 0o600, flag: 'wx' });
    return hostKey;
  } catch (err) {
    if (err?.code === 'EEXIST') return readHostKey(filePath);
    throw err;
  }
}

/**
 * 用宿主密钥包装主密钥（AES-256-GCM）。
 *
 * @param {string} masterKey 主密钥
 * @param {string} hostKey 宿主密钥
 * @returns {string} iv:tag:cipher 十六进制串
 */
function wrapMasterKey(masterKey, hostKey) {
  const key = scryptSync(hostKey, WRAP_SALT, 32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(masterKey, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * 用宿主密钥解包主密钥。
 *
 * @param {string} wrapped iv:tag:cipher 十六进制串
 * @param {string} hostKey 宿主密钥
 * @returns {string} 主密钥
 */
function unwrapMasterKey(wrapped, hostKey) {
  const parts = String(wrapped || '').split(':');
  if (parts.length !== 3) {
    throw new Error('密钥环密文格式非法');
  }
  const key = scryptSync(hostKey, WRAP_SALT, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[0], 'hex'));
  decipher.setAuthTag(Buffer.from(parts[1], 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(parts[2], 'hex')), decipher.final()]).toString('utf8');
}

/**
 * 判断数据库是否已有密钥环记录。
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite SQLite 连接
 * @returns {boolean} 是否存在记录
 */
export function hasKeyringRecord(sqlite) {
  return Boolean(sqlite.prepare('SELECT 1 AS hit FROM system_settings WHERE key = ?').get(SETTING_KEY));
}

/**
 * 读取密钥环记录。
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite SQLite 连接
 * @returns {{wrapped: string, fingerprint: string}|null} 记录
 */
function readRecord(sqlite) {
  const row = sqlite.prepare('SELECT value_json FROM system_settings WHERE key = ?').get(SETTING_KEY);
  if (!row) return null;
  let parsed;
  try {
    parsed = JSON.parse(row.value_json);
  } catch {
    throw new Error('密钥环记录 JSON 格式非法');
  }
  if (!parsed || typeof parsed.wrapped !== 'string' || typeof parsed.fingerprint !== 'string') {
    throw new Error('密钥环记录格式非法');
  }
  return parsed;
}

/**
 * 写入密钥环记录。
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite SQLite 连接
 * @param {(fn: () => any) => any} runInTransaction 事务执行器
 * @param {() => string} nextTimestamp 时间戳生成器
 * @param {{wrapped: string, fingerprint: string}} record 记录
 */
function writeRecord(sqlite, runInTransaction, nextTimestamp, record) {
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

/**
 * 判断数据库是否已经存在加密的 AI Key。
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite SQLite 连接
 * @returns {boolean} 是否存在 enc:v1 密文
 */
function hasEncryptedAiKeys(sqlite) {
  return Boolean(sqlite.prepare("SELECT 1 AS hit FROM ai_configs WHERE api_key LIKE 'enc:v1:%' LIMIT 1").get());
}

/**
 * 初始化密钥环：优先使用 YIJING_MASTER_KEY；否则从数据库记录与宿主密钥解包；首次启动自动生成。
 * 支持的来源：env / keyring / generated；内存数据库不落盘。
 *
 * @param {object} deps 依赖
 * @param {import('node:sqlite').DatabaseSync} deps.sqlite SQLite 连接
 * @param {(fn: () => any) => any} deps.runInTransaction 事务执行器
 * @param {() => string} deps.nextTimestamp 时间戳生成器
 * @param {string} deps.dbPath 数据库路径
 * @returns {{active: boolean, source: string}} 密钥环状态
 */
export function initializeKeyring({ sqlite, runInTransaction, nextTimestamp, dbPath }) {
  const envKey = String(process.env.YIJING_MASTER_KEY || '').trim();
  const record = readRecord(sqlite);
  const hostKeyPath = resolveHostKeyPath(dbPath);
  let masterKey;
  let source;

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

  setRuntimeMasterKey(masterKey);
  currentStatus = { active: true, source };
  return { ...currentStatus, masterKey };
}

/**
 * 清除运行时主密钥状态；存在环境变量时标记为 env 来源。
 */
export function resetKeyringStatus() {
  setRuntimeMasterKey(null);
  currentStatus = {
    active: false,
    source: String(process.env.YIJING_MASTER_KEY || '').trim() ? 'env' : 'none'
  };
}

/**
 * 读取当前密钥环状态。
 *
 * @returns {{active: boolean, source: string}} 状态
 */
export function getKeyringStatus() {
  return { ...currentStatus };
}
