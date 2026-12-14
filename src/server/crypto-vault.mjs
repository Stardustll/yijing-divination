import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

const VAULT_PREFIX = 'enc:v1:';
const VAULT_SALT = 'yijing-vault-v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;

const DERIVED_KEY_CACHE = new Map();
const MAX_DERIVED_KEY_CACHE = 16;
let runtimeMasterKey = null;

/**
 * 设置进程级运行时主密钥（由密钥环在启动时解析并注入）；传 null 清除。
 *
 * @param {string|null|undefined} key 解析后的主密钥
 */
export function setRuntimeMasterKey(key) {
  runtimeMasterKey = key === null || key === undefined ? null : String(key).trim();
}

/**
 * 判断当前进程或给定显式主密钥是否具备可用的主密钥（显式主密钥优先，其次运行时密钥环或环境变量）。
 *
 * @param {string|undefined} [masterKey] 可选显式主密钥
 * @returns {boolean} 是否存在可用主密钥
 */
export function hasVaultKey(masterKey) {
  const explicit = masterKey !== undefined ? String(masterKey || '').trim() : '';
  return Boolean(explicit || runtimeMasterKey || String(process.env.YIJING_MASTER_KEY || '').trim());
}

/**
 * 校验并派生 AES-256-GCM 静态加密使用的 32 字节密钥（多实例有界缓存以避免高频加解密重复执行 scrypt）。
 *
 * @param {string|undefined} masterKey 可选显式主密钥（为空时回退运行时密钥或 process.env.YIJING_MASTER_KEY）
 * @returns {Buffer|null} 派生后的 32 字节密钥缓冲区；未配置主密钥时返回 null
 */
function resolveDerivedKey(masterKey) {
  const explicit = masterKey !== undefined ? String(masterKey || '').trim() : '';
  const raw = explicit || runtimeMasterKey || String(process.env.YIJING_MASTER_KEY || '').trim();
  if (!raw) return null;
  if (DERIVED_KEY_CACHE.has(raw)) {
    return DERIVED_KEY_CACHE.get(raw);
  }
  const derived = scryptSync(raw, VAULT_SALT, KEY_BYTES);
  if (DERIVED_KEY_CACHE.size >= MAX_DERIVED_KEY_CACHE) {
    const oldest = DERIVED_KEY_CACHE.keys().next().value;
    if (oldest !== undefined) DERIVED_KEY_CACHE.delete(oldest);
  }
  DERIVED_KEY_CACHE.set(raw, derived);
  return derived;
}

/**
 * 判断给定值是否为本模块生成的 AES-256-GCM 静态加密密文（前缀 enc:v1:）。
 *
 * @param {unknown} value 待检测值
 * @returns {boolean} 是否为静态加密密文
 */
export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(VAULT_PREFIX);
}

/**
 * 使用 AES-256-GCM 对敏感密钥进行静态加密。
 * 当配置了主密钥（入参 masterKey 或环境变量 YIJING_MASTER_KEY）时返回 `enc:v1:<ivHex>:<tagHex>:<cipherHex>`；
 * 未配置主密钥时原样返回明文以保持本机轻量零配置使用体验。
 *
 * @param {string} plaintext 明文密钥（空值直接返回空串；已加密串原样返回避免二次加密）
 * @param {string} [masterKey] 可选显式主密钥（默认读取 process.env.YIJING_MASTER_KEY）
 * @returns {string} 加密密文或原明文
 */
export function encryptSecret(plaintext, masterKey) {
  const raw = String(plaintext || '');
  if (!raw || isEncryptedSecret(raw)) return raw;
  const key = resolveDerivedKey(masterKey);
  if (!key) return raw;

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * 解密由 encryptSecret 生成的 AES-256-GCM 静态密文；若输入不以 `enc:v1:` 开头则原样返回以无缝兼容历史明文记录。
 *
 * @param {string} stored 数据库存储的密文或历史明文
 * @param {string} [masterKey] 可选显式主密钥（默认读取 process.env.YIJING_MASTER_KEY）
 * @returns {string} 解密后的明文字符串
 */
export function decryptSecret(stored, masterKey) {
  const raw = String(stored || '');
  if (!raw || !isEncryptedSecret(raw)) return raw;

  const key = resolveDerivedKey(masterKey);
  if (!key) {
    throw new Error('检测到静态加密的 API 密钥，但未配置 YIJING_MASTER_KEY 主密钥');
  }

  const parts = raw.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
    throw new Error('加密密钥格式非法');
  }
  const iv = Buffer.from(parts[2], 'hex');
  const tag = Buffer.from(parts[3], 'hex');
  const ciphertext = Buffer.from(parts[4], 'hex');

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
