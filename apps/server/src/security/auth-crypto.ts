/**
 * Password hashing (`scrypt`), constant-time verification, session/access-pass tokens, cookies, and device labels.
 */
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const SCRYPT_KEYLEN = 64;
const scryptAsync = promisify(scrypt);
export const SESSION_COOKIE_NAME = 'yijing_session';
export const ACCESS_PASS_COOKIE_NAME = 'yijing_access_pass';
export const DUMMY_PASSWORD_HASH = `scrypt$${'00'.repeat(16)}$${'00'.repeat(SCRYPT_KEYLEN)}`;

/**
 * Hash a plaintext password with a random 16-byte salt via Node's async `scrypt` (libuv thread pool,
 * does not block the main event loop). Format matches v1.4.3 (`scrypt$<saltHex>$<derivedHex>`).
 *
 * @param password Plaintext password.
 * @returns Promise resolving to serialized password hash.
 */
export async function hashPassword(password: string): Promise<string> {
  const raw = String(password || '');
  if (!raw) throw new Error('密码不能为空');
  const saltHex = randomBytes(16).toString('hex');
  const derived = (await scryptAsync(raw, saltHex, SCRYPT_KEYLEN)) as Buffer;
  return `scrypt$${saltHex}$${derived.toString('hex')}`;
}

/**
 * Startup-only synchronous hash for seeding the initial admin before the event loop serves requests.
 * Runtime request paths must use {@link hashPassword}.
 *
 * @param password Plaintext password.
 * @returns Serialized password hash.
 */
export function hashPasswordSync(password: string): string {
  const raw = String(password || '');
  if (!raw) throw new Error('密码不能为空');
  const saltHex = randomBytes(16).toString('hex');
  const derivedHex = scryptSync(raw, saltHex, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${saltHex}$${derivedHex}`;
}

/**
 * Verify a plaintext password against a stored `scrypt$salt$derived` hash in constant time using async `scrypt`.
 *
 * @param password Candidate plaintext password.
 * @param storedHash Stored scrypt hash string.
 * @returns Promise resolving to true if password matches.
 */
export async function verifyPassword(password: string, storedHash: string | null | undefined): Promise<boolean> {
  if (!password || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, saltHex, derivedHex] = parts;
  if (!saltHex || !derivedHex || derivedHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(derivedHex)) return false;
  const expected = Buffer.from(derivedHex, 'hex');
  if (expected.length === 0) return false;
  const actual = (await scryptAsync(String(password), saltHex, expected.length)) as Buffer;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Compute SHA-256 hex digest of a bearer/session/access-pass token for database lookup.
 *
 * @param token Raw token string.
 * @returns 64-char hex digest.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(String(token || '')).digest('hex');
}

/**
 * Generate a 256-bit cryptographically random session token alongside its SHA-256 storage hash.
 *
 * @returns Plaintext hex token and SHA-256 hash.
 */
export function generateSessionToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('hex');
  return { token, tokenHash: hashToken(token) };
}

/**
 * Extract user authentication token from `Authorization: Bearer <token>` or `Cookie: yijing_session=<hex>`.
 *
 * @param authorization Authorization header value.
 * @param cookieHeader Raw Cookie header value.
 * @returns Extracted token or null.
 */
export function extractAuthToken(authorization?: string | null, cookieHeader?: string | null): string | null {
  const authHeader = String(authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookie = String(cookieHeader || '');
  if (cookie) {
    for (const pair of cookie.split(';')) {
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      if (pair.slice(0, idx).trim() === SESSION_COOKIE_NAME) {
        const val = pair.slice(idx + 1).trim();
        if (/^[0-9a-f]{64}$/i.test(val)) return val;
      }
    }
  }
  return null;
}

/**
 * Extract site access-code guest pass token from `X-Access-Pass` header or `Cookie: yijing_access_pass=<hex>`.
 *
 * @param xAccessPass X-Access-Pass header value.
 * @param cookieHeader Raw Cookie header value.
 * @returns Lowercase 64-char hex token or null.
 */
export function extractAccessPassToken(xAccessPass?: string | null, cookieHeader?: string | null): string | null {
  const headerToken = String(xAccessPass || '').trim();
  if (/^[0-9a-f]{64}$/i.test(headerToken)) return headerToken.toLowerCase();
  const cookie = String(cookieHeader || '');
  if (cookie) {
    for (const pair of cookie.split(';')) {
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      if (pair.slice(0, idx).trim() === ACCESS_PASS_COOKIE_NAME) {
        const val = pair.slice(idx + 1).trim();
        if (/^[0-9a-f]{64}$/i.test(val)) return val.toLowerCase();
      }
    }
  }
  return null;
}

/**
 * Build an `HttpOnly; Path=/; SameSite=Lax` Set-Cookie value for user sessions.
 *
 * @param token Session token (pass empty string to clear immediately).
 * @param maxAgeSec Cookie TTL in seconds (default 30 days).
 * @param options Optional `secure` flag for HTTPS deployments.
 * @returns Set-Cookie header string.
 */
export function buildSessionCookie(token: string, maxAgeSec = 2592000, options: { secure?: boolean } = {}): string {
  const safeMaxAge = token && Number(maxAgeSec) > 0 ? Math.floor(Number(maxAgeSec)) : 0;
  const encoded = token && safeMaxAge > 0 ? encodeURIComponent(token) : '';
  return `${SESSION_COOKIE_NAME}=${encoded}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${safeMaxAge}${options.secure ? '; Secure' : ''}`;
}

/**
 * Build an `HttpOnly; Path=/; SameSite=Lax` Set-Cookie value for guest access-code passes.
 *
 * @param token Guest pass token (pass empty string to clear).
 * @param maxAgeSec Cookie TTL in seconds (default 24 hours).
 * @param options Optional `secure` flag for HTTPS deployments.
 * @returns Set-Cookie header string.
 */
export function buildAccessPassCookie(token: string, maxAgeSec = 86400, options: { secure?: boolean } = {}): string {
  const safeMaxAge = token && Number(maxAgeSec) > 0 ? Math.floor(Number(maxAgeSec)) : 0;
  const encoded = token && safeMaxAge > 0 ? encodeURIComponent(token) : '';
  return `${ACCESS_PASS_COOKIE_NAME}=${encoded}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${safeMaxAge}${options.secure ? '; Secure' : ''}`;
}

/**
 * Derive a human-readable device label from an explicit label and HTTP User-Agent.
 *
 * @param explicitLabel Client-provided device label.
 * @param userAgent Request User-Agent string.
 * @returns Normalized label (<= 120 chars).
 */
export function resolveDeviceLabel(explicitLabel = '', userAgent = ''): string {
  const label = String(explicitLabel || '').trim();
  const ua = String(userAgent || '').trim();
  if (label && label.toLowerCase() !== 'web') return label.slice(0, 120);
  if (!ua) return (label || 'web').slice(0, 120);

  let os = '';
  if (/iPhone|iPad|iPod/i.test(ua)) os = /iPad/i.test(ua) ? 'iPad' : 'iPhone';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let client = '';
  if (/Tauri/i.test(ua)) client = '桌面端';
  else if (/Capacitor|; wv\)/i.test(ua)) client = '移动端';
  else if (/Edg\//i.test(ua)) client = 'Edge';
  else if (/Firefox\//i.test(ua)) client = 'Firefox';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) client = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) client = 'Safari';

  if (os && client) return `${os} · ${client}`;
  if (os || client) return os || client;
  return (label || 'web').slice(0, 120);
}
