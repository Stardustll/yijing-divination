import {
  EncryptedBlobEnvelopeSchema,
  Pbkdf2KdfParamsSchema,
  type EncryptedBlobEnvelope,
  type KdfParams,
  type Pbkdf2KdfParams
} from '@yijing/contracts';

export const DEFAULT_PBKDF2_ITERATIONS = 310000;
export const MIN_PBKDF2_ITERATIONS = 100000;
export const MAX_PBKDF2_ITERATIONS = 2000000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Convert raw bytes to standard Base64 without stack overflow on large payloads.
 *
 * @param bytes Input byte array.
 * @returns Standard Base64 string.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j]!);
    }
  }
  return globalThis.btoa(binary);
}

/**
 * Decode standard Base64 into a Uint8Array backed by a fresh ArrayBuffer.
 *
 * @param text Base64 encoded string.
 * @returns Decoded bytes.
 */
export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = globalThis.atob(text);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Convert bytes to lowercase hexadecimal string.
 *
 * @param bytes Input bytes.
 * @returns Lowercase hex string.
 */
export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Encode a UTF-8 string into an ArrayBuffer-backed Uint8Array.
 *
 * @param input Text string.
 * @returns UTF-8 byte array.
 */
export function utf8ToBytes(input: string): Uint8Array<ArrayBuffer> {
  const encoded = textEncoder.encode(input);
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

/**
 * Compute lowercase SHA-256 hex digest using standard Web Crypto.
 *
 * @param data UTF-8 string or raw bytes to digest.
 * @returns 64-character lowercase SHA-256 hex digest.
 */
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const input = typeof data === 'string' ? utf8ToBytes(data) : new Uint8Array(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Compute HMAC-SHA256 raw bytes using standard Web Crypto.
 *
 * @param key Secret key string or raw bytes.
 * @param data Message string or raw bytes.
 * @returns 32-byte HMAC-SHA256 digest.
 */
export async function hmacSha256(
  key: string | Uint8Array,
  data: string | Uint8Array
): Promise<Uint8Array<ArrayBuffer>> {
  const rawKey = typeof key === 'string' ? utf8ToBytes(key) : new Uint8Array(key);
  const rawData = typeof data === 'string' ? utf8ToBytes(data) : new Uint8Array(data);
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, rawData);
  return new Uint8Array(sig);
}

/**
 * Create fresh PBKDF2-SHA256 KDF parameters with cryptographically random salt.
 *
 * @param iterations PBKDF2 iteration count (100000..2000000, default 310000).
 * @param saltBytes Random salt byte length (16..64, default 16).
 * @returns Schema-valid Pbkdf2KdfParams.
 */
export function createPbkdf2Params(
  iterations = DEFAULT_PBKDF2_ITERATIONS,
  saltBytes = 16
): Pbkdf2KdfParams {
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS || iterations > MAX_PBKDF2_ITERATIONS) {
    throw new Error(`PBKDF2 iterations must be between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}`);
  }
  const salt = new Uint8Array(new ArrayBuffer(saltBytes));
  globalThis.crypto.getRandomValues(salt);
  return Pbkdf2KdfParamsSchema.parse({
    name: 'PBKDF2',
    hash: 'SHA-256',
    iterations,
    salt: bytesToBase64(salt)
  });
}

/**
 * Derive an AES-256-GCM CryptoKey from a user passphrase and PBKDF2-SHA256 parameters.
 *
 * @param passphrase User secret passphrase.
 * @param kdf PBKDF2-SHA256 derivation parameters.
 * @returns Non-extractable AES-256-GCM CryptoKey.
 */
export async function deriveAesGcmKey(
  passphrase: string,
  kdf: KdfParams
): Promise<CryptoKey> {
  if (!passphrase) throw new Error('E2EE 加密或解密必须提供非空口令');
  if (kdf.name !== 'PBKDF2') {
    throw new Error(`当前 WebCrypto 运行时仅支持 PBKDF2-SHA256，不支持 ${kdf.name}`);
  }
  const parsed = Pbkdf2KdfParamsSchema.parse(kdf);
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    utf8ToBytes(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: base64ToBytes(parsed.salt),
      iterations: parsed.iterations,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export interface EncryptBlobOptions {
  passphrase?: string;
  key?: CryptoKey;
  kdf?: Pbkdf2KdfParams;
  iterations?: number;
  aad?: string;
  keyId?: string;
  includeKdf?: boolean;
}

/**
 * Encrypt any JSON-serializable payload into an `@yijing/contracts` `EncryptedBlobEnvelope` using AES-256-GCM.
 *
 * @param payload JSON-serializable data to protect.
 * @param options Encryption key or passphrase + KDF parameters and optional AAD.
 * @returns Schema-validated EncryptedBlobEnvelope (zero plaintext leakage).
 */
export async function encryptBlobEnvelope(
  payload: unknown,
  options: EncryptBlobOptions
): Promise<EncryptedBlobEnvelope> {
  let cryptoKey = options.key;
  let resolvedKdf = options.kdf;
  if (!cryptoKey) {
    if (!options.passphrase) throw new Error('encryptBlobEnvelope 必须提供 key 或 passphrase');
    resolvedKdf = resolvedKdf ?? createPbkdf2Params(options.iterations ?? DEFAULT_PBKDF2_ITERATIONS);
    cryptoKey = await deriveAesGcmKey(options.passphrase, resolvedKdf);
  }

  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const plaintext = utf8ToBytes(JSON.stringify(payload));
  const algorithm: AesGcmParams = options.aad
    ? { name: 'AES-GCM', iv, additionalData: utf8ToBytes(options.aad) }
    : { name: 'AES-GCM', iv };
  const encryptedBuf = await globalThis.crypto.subtle.encrypt(algorithm, cryptoKey, plaintext);
  const cipherBytes = new Uint8Array(encryptedBuf);
  const sha256 = await sha256Hex(cipherBytes);

  const includeKdf = options.includeKdf ?? !options.key;
  return EncryptedBlobEnvelopeSchema.parse({
    version: 1,
    ...(includeKdf && resolvedKdf ? { kdf: resolvedKdf } : {}),
    ...(options.keyId ? { keyId: options.keyId } : {}),
    cipher: {
      name: 'AES-256-GCM',
      iv: bytesToBase64(iv),
      ...(options.aad ? { aad: options.aad } : {})
    },
    ciphertext: bytesToBase64(cipherBytes),
    sha256
  });
}

export interface DecryptBlobOptions {
  passphrase?: string;
  key?: CryptoKey;
  kdf?: KdfParams;
  expectedAad?: string;
}

/**
 * Verify ciphertext integrity and decrypt an `EncryptedBlobEnvelope` back to its JSON payload.
 *
 * @param envelope Encrypted blob envelope.
 * @param options Pre-derived CryptoKey or passphrase (+ fallback KDF if omitted from envelope).
 * @returns Decrypted parsed JSON value.
 */
export async function decryptBlobEnvelope<T = unknown>(
  envelope: EncryptedBlobEnvelope,
  options: DecryptBlobOptions
): Promise<T> {
  const parsed = EncryptedBlobEnvelopeSchema.parse(envelope);
  if (options.expectedAad !== undefined && parsed.cipher.aad !== options.expectedAad) {
    throw new Error('E2EE 密文 AAD 绑定不匹配，已拒绝解密');
  }

  const iv = base64ToBytes(parsed.cipher.iv);
  const cipherBytes = base64ToBytes(parsed.ciphertext);
  if (parsed.sha256) {
    const actualHash = await sha256Hex(cipherBytes);
    if (actualHash !== parsed.sha256.toLowerCase()) {
      throw new Error('E2EE 密文 SHA-256 校验失败，数据可能已损坏');
    }
  }

  let cryptoKey = options.key;
  if (!cryptoKey) {
    const kdf = parsed.kdf ?? options.kdf;
    if (!options.passphrase || !kdf) {
      throw new Error('decryptBlobEnvelope 缺少解密密钥或口令/KDF 参数');
    }
    cryptoKey = await deriveAesGcmKey(options.passphrase, kdf);
  }

  const algorithm: AesGcmParams = parsed.cipher.aad
    ? { name: 'AES-GCM', iv, additionalData: utf8ToBytes(parsed.cipher.aad) }
    : { name: 'AES-GCM', iv };

  let decrypted: ArrayBuffer;
  try {
    decrypted = await globalThis.crypto.subtle.decrypt(algorithm, cryptoKey, cipherBytes);
  } catch {
    throw new Error('E2EE 解密失败：口令错误或密文已篡改');
  }

  return JSON.parse(textDecoder.decode(decrypted)) as T;
}
