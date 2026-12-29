/**
 * AES-256-GCM secret vault 100% wire-compatible with v1.4.3 (`enc:v1:<ivHex>:<tagHex>:<cipherHex>`).
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

const VAULT_PREFIX = 'enc:v1:';
const VAULT_SALT = 'yijing-vault-v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;

const DERIVED_KEY_CACHE = new Map<string, Buffer>();
const MAX_DERIVED_KEY_CACHE = 16;
let runtimeMasterKey: string | null = null;

/**
 * Set or clear the process-wide runtime master key resolved by the keyring at startup.
 *
 * @param key Master key string, or null to clear.
 */
export function setRuntimeMasterKey(key: string | null | undefined): void {
  runtimeMasterKey = key === null || key === undefined ? null : String(key).trim();
}

/**
 * Determine whether an explicit, runtime, or environment master key is available.
 *
 * @param masterKey Optional per-database master key override.
 * @returns True when encryption/decryption key material is configured.
 */
export function hasVaultKey(masterKey?: string): boolean {
  const explicit = masterKey !== undefined ? String(masterKey || '').trim() : '';
  return Boolean(explicit || runtimeMasterKey || String(process.env.YIJING_MASTER_KEY || '').trim());
}

function resolveDerivedKey(masterKey?: string): Buffer | null {
  const explicit = masterKey !== undefined ? String(masterKey || '').trim() : '';
  const raw = explicit || runtimeMasterKey || String(process.env.YIJING_MASTER_KEY || '').trim();
  if (!raw) return null;
  const cached = DERIVED_KEY_CACHE.get(raw);
  if (cached) return cached;
  const derived = scryptSync(raw, VAULT_SALT, KEY_BYTES);
  if (DERIVED_KEY_CACHE.size >= MAX_DERIVED_KEY_CACHE) {
    const oldest = DERIVED_KEY_CACHE.keys().next().value;
    if (oldest !== undefined) DERIVED_KEY_CACHE.delete(oldest);
  }
  DERIVED_KEY_CACHE.set(raw, derived);
  return derived;
}

/**
 * Check whether a stored value is already encrypted with the `enc:v1:` AES-256-GCM envelope.
 *
 * @param value Candidate database column value.
 * @returns True if value starts with `enc:v1:`.
 */
export function isEncryptedSecret(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(VAULT_PREFIX);
}

/**
 * Encrypt a secret with AES-256-GCM into `enc:v1:<ivHex>:<tagHex>:<cipherHex>`.
 * Empty values and already-encrypted strings are returned unchanged; fails closed when no master key is configured.
 *
 * @param plaintext Secret string to encrypt.
 * @param masterKey Optional explicit master key.
 * @returns Encrypted ciphertext or empty/already-encrypted input.
 */
export function encryptSecret(plaintext: string | null | undefined, masterKey?: string): string {
  const raw = String(plaintext || '');
  if (!raw || isEncryptedSecret(raw)) return raw;
  const key = resolveDerivedKey(masterKey);
  if (!key) {
    throw new Error('缺少加密主密钥（YIJING_MASTER_KEY），已拒绝明文存储敏感凭据');
  }

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypt an `enc:v1:` AES-256-GCM ciphertext; non-encrypted legacy plaintext strings pass through unchanged.
 *
 * @param stored Stored ciphertext or legacy plaintext.
 * @param masterKey Optional explicit master key.
 * @returns Decrypted plaintext string.
 */
export function decryptSecret(stored: string | null | undefined, masterKey?: string): string {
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
  const ivHex = parts[2]!;
  const tagHex = parts[3]!;
  const cipherHex = parts[4]!;
  if (!/^[0-9a-f]{24}$/i.test(ivHex) || !/^[0-9a-f]{32}$/i.test(tagHex) || cipherHex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(cipherHex)) {
    throw new Error('加密密钥格式非法');
  }
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(cipherHex, 'hex');

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
