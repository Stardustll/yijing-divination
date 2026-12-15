import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SCRYPT_KEYLEN = 64;
const SESSION_COOKIE_NAME = 'yijing_session';
const ACCESS_PASS_COOKIE_NAME = 'yijing_access_pass';
const RESERVED_USERNAMES = new Set(['local', 'system', 'cli', '__global_default__', '__global_ai__']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const VALID_AVATAR_PRESETS = new Set(['taiji', 'qian', 'kun', 'cinnabar', 'indigo', 'jade', 'ochre', 'plum']);
export const MAX_AVATAR_URL_BYTES = 163840;
const AVATAR_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
export const DUMMY_PASSWORD_HASH = `scrypt$${'00'.repeat(16)}$${'00'.repeat(SCRYPT_KEYLEN)}`;

/**
 * 使用随机 16 字节盐值与 Node 原生 scrypt 对密码执行单向哈希（返回 scrypt$<saltHex>$<derivedHex>）。
 *
 * @param {string} password 明文密码
 * @returns {string} 序列化后的加盐密码哈希串
 */
export function hashPassword(password) {
  const raw = String(password || '');
  if (!raw) {
    throw new Error('密码不能为空');
  }
  const saltHex = randomBytes(16).toString('hex');
  const derivedHex = scryptSync(raw, saltHex, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${saltHex}$${derivedHex}`;
}

/**
 * 使用常量时间比对（timingSafeEqual）校验明文密码与存储的 scrypt 哈希是否一致。
 *
 * @param {string} password 待校验的明文密码
 * @param {string} storedHash 数据库存储的 scrypt$<saltHex>$<derivedHex> 哈希串
 * @returns {boolean} 校验通过返回 true，否则返回 false
 */
export function verifyPassword(password, storedHash) {
  if (!password || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, saltHex, derivedHex] = parts;
  if (!saltHex || !derivedHex || derivedHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(derivedHex)) return false;
  const expected = Buffer.from(derivedHex, 'hex');
  if (expected.length === 0) return false;
  const actual = scryptSync(String(password), saltHex, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * 校验用户名规范：2~32 位非空白非控制字符，禁止包含 @（防与邮箱登录撞车）及系统保留标识。
 *
 * @param {string} username 待校验的用户名
 * @returns {string} 错误提示；空串表示通过
 */
export function validateUsername(username) {
  const value = String(username || '').trim();
  if (value.length < 2 || value.length > 32 || /\s/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) {
    return '用户名须为 2~32 位非空白字符';
  }
  if (value.includes('@')) {
    return '用户名不能包含 @ 字符，请使用独立用户名';
  }
  if (RESERVED_USERNAMES.has(value.toLowerCase())) {
    return '该用户名为系统保留标识，请更换其他用户名';
  }
  return '';
}

/**
 * 校验邮箱格式及长度上限（254 字符）。
 *
 * @param {string} email 待校验的邮箱地址
 * @returns {string} 错误提示；空串表示通过
 */
export function validateEmail(email) {
  const value = String(email || '').trim();
  if (!value) return '';
  if (value.length > 254 || !EMAIL_RE.test(value)) {
    return '邮箱格式不正确';
  }
  return '';
}

/**
 * 校验用户自定义头像或内置预设标识，仅允许空值、合法 preset:<id> 或不超过 160KB 的 PNG/JPEG/WebP Base64 Data URL。
 *
 * @param {string|null|undefined} avatarUrl 待校验的头像字段
 * @returns {string} 错误提示；空串表示通过
 */
export function validateAvatarUrl(avatarUrl) {
  if (avatarUrl === null || avatarUrl === undefined) return '';
  const value = String(avatarUrl).trim();
  if (!value) return '';
  if (value.startsWith('preset:')) {
    const presetId = value.slice('preset:'.length);
    if (!VALID_AVATAR_PRESETS.has(presetId)) {
      return '未知的头像预设样式';
    }
    return '';
  }
  if (/^data:image\/svg\+xml/i.test(value) || /^https?:\/\//i.test(value)) {
    return '头像不支持外链或 SVG 图片，请上传 PNG/JPEG/WebP 或选用国风预设';
  }
  if (!AVATAR_DATA_URL_RE.test(value)) {
    return '头像格式无效，仅支持 PNG/JPEG/WebP 图片或预设头像';
  }
  if (Buffer.byteLength(value, 'utf8') > MAX_AVATAR_URL_BYTES) {
    return '头像图片编码体积超出 160KB 上限，请裁剪或更换更小图片';
  }
  return '';
}

/**
 * 校验用户设置的密码强度：至少 8 位，且同时包含字母和数字。
 *
 * @param {string} password 明文密码
 * @returns {string} 错误提示；空串表示通过
 */
export function validatePasswordStrength(password) {
  const value = String(password || '');
  if (value.length < 8 || !/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    return '密码至少 8 位，且需同时包含字母和数字';
  }
  return '';
}

/**
 * 根据显式设备标签与 User-Agent 解析可读设备名称（如 macOS · Chrome、Android WebView）。
 *
 * @param {string} [explicitLabel] 客户端传入的设备标签
 * @param {string} [userAgent] HTTP User-Agent 头
 * @returns {string} 规范化后的可读设备标签（≤120 字符）
 */
export function resolveDeviceLabel(explicitLabel = '', userAgent = '') {
  const label = String(explicitLabel || '').trim();
  const ua = String(userAgent || '').trim();
  if (label && label.toLowerCase() !== 'web') {
    return label.slice(0, 120);
  }
  if (!ua) {
    return (label || 'web').slice(0, 120);
  }
  let os = '';
  if (/iPhone|iPad|iPod/i.test(ua)) os = /iPad/i.test(ua) ? 'iPad' : 'iPhone';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let client = '';
  if (/Tauri/i.test(ua)) client = '桌面端';
  else if (/; wv\)/i.test(ua) || /YijingAndroid/i.test(ua)) client = 'WebView';
  else if (/Edg\//i.test(ua)) client = 'Edge';
  else if (/Firefox\//i.test(ua)) client = 'Firefox';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) client = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) client = 'Safari';
  else if (/curl\//i.test(ua)) client = 'curl';
  else if (/node|undici/i.test(ua)) client = 'Node CLI';

  if (os && client) return `${os} · ${client}`;
  if (os || client) return os || client;
  return (label || 'web').slice(0, 120);
}

/**
 * 计算认证 Token 的 SHA-256 摘要，用于会话落库与比对。
 *
 * @param {string} token 明文 Token
 * @returns {string} 十六进制摘要
 */
export function hashToken(token) {
  return createHash('sha256').update(String(token || '')).digest('hex');
}

/**
 * 生成高熵随机 32 字节会话 Token 及其对应的 SHA-256 存储哈希。
 *
 * @returns {{ token: string, tokenHash: string }} 明文 Token 与入库摘要
 */
export function generateSessionToken() {
  const token = randomBytes(32).toString('hex');
  return { token, tokenHash: hashToken(token) };
}

/**
 * 从 HTTP 请求头依次提取认证 Token（优先 Authorization: Bearer，其次 Cookie: yijing_session）。
 *
 * @param {import('node:http').IncomingMessage|{ headers?: Record<string, string> }} req HTTP 请求对象
 * @returns {string|null} 提取到的原始 Token，未携带时返回 null
 */
export function extractAuthToken(req) {
  const headers = req?.headers || {};
  const authHeader = String(headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  const cookieHeader = String(headers.cookie || '');
  if (cookieHeader) {
    for (const pair of cookieHeader.split(';')) {
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      const key = pair.slice(0, idx).trim();
      if (key === SESSION_COOKIE_NAME) {
        const val = pair.slice(idx + 1).trim();
        // Session cookies are generated as hex; percent-decoding untrusted cookie data is unnecessary.
        if (/^[0-9a-f]{64}$/.test(val)) return val;
      }
    }
  }

  return null;
}

/**
 * 构造安全的会话 Cookie 响应头字符串（HttpOnly; Path=/; SameSite=Lax；HTTPS 可加 Secure）。
 *
 * @param {string} token 会话 Token（传入空字符串可立即清除 Cookie）
 * @param {number} [maxAgeSec=2592000] 有效期秒数（默认 30 天）
 * @param {{ secure?: boolean }} [options] 可选属性，`secure` 为 true 时附加 Secure
 * @returns {string} Set-Cookie 头值
 */
export function buildSessionCookie(token, maxAgeSec = 2592000, { secure = false } = {}) {
  const safeMaxAge = token && Number(maxAgeSec) > 0 ? Math.floor(Number(maxAgeSec)) : 0;
  const encoded = token && safeMaxAge > 0 ? encodeURIComponent(token) : '';
  return `${SESSION_COOKIE_NAME}=${encoded}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${safeMaxAge}${secure ? '; Secure' : ''}`;
}

/**
 * 从 HTTP 请求头或 Cookie 中提取网站访问码通行 Token（优先 X-Access-Pass，其次 Cookie: yijing_access_pass）。
 *
 * @param {import('node:http').IncomingMessage|{ headers?: Record<string, string> }} req HTTP 请求对象
 * @returns {string|null} 提取到的 64 位十六进制通行 Token，未携带或格式无效时返回 null
 */
export function extractAccessPassToken(req) {
  const headers = req?.headers || {};
  const headerToken = String(headers['x-access-pass'] || '').trim();
  if (/^[0-9a-f]{64}$/i.test(headerToken)) {
    return headerToken.toLowerCase();
  }

  const cookieHeader = String(headers.cookie || '');
  if (cookieHeader) {
    for (const pair of cookieHeader.split(';')) {
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      const key = pair.slice(0, idx).trim();
      if (key === ACCESS_PASS_COOKIE_NAME) {
        const val = pair.slice(idx + 1).trim();
        if (/^[0-9a-f]{64}$/i.test(val)) return val.toLowerCase();
      }
    }
  }

  return null;
}

/**
 * 构造网站访问码通行证 Cookie 响应头字符串（HttpOnly; Path=/; SameSite=Lax；HTTPS 可加 Secure）。
 *
 * @param {string} token 通行 Token（传入空字符串可立即清除 Cookie）
 * @param {number} [maxAgeSec=86400] 有效期秒数（默认 24 小时）
 * @param {{ secure?: boolean }} [options] 可选属性，`secure` 为 true 时附加 Secure
 * @returns {string} Set-Cookie 头值
 */
export function buildAccessPassCookie(token, maxAgeSec = 86400, { secure = false } = {}) {
  const safeMaxAge = token && Number(maxAgeSec) > 0 ? Math.floor(Number(maxAgeSec)) : 0;
  const encoded = token && safeMaxAge > 0 ? encodeURIComponent(token) : '';
  return `${ACCESS_PASS_COOKIE_NAME}=${encoded}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${safeMaxAge}${secure ? '; Secure' : ''}`;
}
