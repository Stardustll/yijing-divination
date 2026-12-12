/**
 * @fileoverview 备份文件加密：PBKDF2(SHA-256) 派生密钥 + AES-GCM，纯浏览器 WebCrypto 实现，不依赖服务端。
 * 加密文件仍是 JSON 信封，导入端据此识别格式并提示输入密码。
 */

const ENVELOPE_FORMAT = 'yijing-backup-encrypted';
const KDF_ITERATIONS = 600000;
const MAX_KDF_ITERATIONS = 2000000;

/**
 * 将字节数组编码为 Base64。
 * @param {Uint8Array} bytes 原始字节
 * @returns {string} Base64 文本
 */
function bytesToBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * 将 Base64 文本解码为字节数组。
 * @param {string} text Base64 文本
 * @returns {Uint8Array} 原始字节
 */
function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * 由密码和盐派生 AES-GCM 256 位密钥。
 * @param {string} password 用户密码
 * @param {Uint8Array} salt 随机盐
 * @param {number} [iterations] PBKDF2 迭代次数
 * @returns {Promise<CryptoKey>} 派生密钥
 */
async function deriveKey(password, salt, iterations = KDF_ITERATIONS) {
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * 用密码加密备份对象，返回可直接写盘的 JSON 信封。
 * @param {object} payload 备份数据
 * @param {string} password 用户密码
 * @returns {Promise<object>} 加密信封
 */
export async function encryptBackup(payload, password) {
  if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持加密备份，请改用明文 JSON');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(payload))
  );
  return {
    format: ENVELOPE_FORMAT,
    version: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF_ITERATIONS, salt: bytesToBase64(salt) },
    cipher: { name: 'AES-GCM', iv: bytesToBase64(iv) },
    data: bytesToBase64(new Uint8Array(ciphertext))
  };
}

/**
 * 判断解析后的 JSON 是否为加密备份信封。
 * @param {unknown} value 解析后的 JSON
 * @returns {boolean} 是否为加密备份
 */
export function isEncryptedBackup(value) {
  return Boolean(value && typeof value === 'object' && value.format === ENVELOPE_FORMAT && typeof value.data === 'string');
}

/**
 * 用密码解密备份信封，返回原始备份对象。
 * @param {object} envelope 加密信封
 * @param {string} password 用户密码
 * @returns {Promise<object>} 备份数据
 */
export async function decryptBackup(envelope, password) {
  if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持解密备份，请换用支持 WebCrypto 的浏览器');
  if (!isEncryptedBackup(envelope)) throw new Error('不是加密备份文件');
  if (Number(envelope.version) !== 1 || envelope.kdf?.name !== 'PBKDF2'
      || envelope.kdf?.hash !== 'SHA-256' || envelope.cipher?.name !== 'AES-GCM') {
    throw new Error('不支持的加密备份版本或算法');
  }
  if (!password) throw new Error('请输入备份密码');
  const iterations = Number(envelope.kdf?.iterations);
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > MAX_KDF_ITERATIONS) {
    throw new Error('加密备份参数不合法');
  }
  let salt;
  let iv;
  let data;
  try {
    salt = base64ToBytes(String(envelope.kdf?.salt || ''));
    iv = base64ToBytes(String(envelope.cipher?.iv || ''));
    data = base64ToBytes(String(envelope.data || ''));
  } catch {
    throw new Error('加密备份文件已损坏');
  }
  if (salt.length < 16 || salt.length > 64 || iv.length !== 12 || data.length < 17) {
    throw new Error('加密备份文件已损坏');
  }
  const key = await deriveKey(password, salt, iterations);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  } catch {
    throw new Error('密码错误或备份文件已损坏');
  }
  try {
    return JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    throw new Error('备份内容不是有效 JSON');
  }
}
