import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { castSingleStep } from './core/casting.mjs';
import { classifyQuestion, divine, exportChartHtml, getHexagramDetail, getMeta, inspectQuestionClarity } from './core/divine.mjs';
import { createDatabase, getDefaultDbPath } from './db/database.mjs';
import {
  getClientServerDatabasePath,
  getClientServerSettingsPath,
  getStoredDesktopServerUrl,
  loadClientServerSettings,
  normalizeClientServerUrl,
  saveClientServerSettings
} from './server/client-server-settings.mjs';
import {
  buildSessionCookie,
  extractAccessPassToken,
  extractAuthToken
} from './auth/auth.mjs';
import {
  SYNC_PROTOCOL_VERSION,
  connectRemoteAccount,
  mergeSyncPayload,
  previewRemoteSync,
  syncLocalDbWithRemote
} from './sync/sync-engine.mjs';
import { createRateLimiter } from './server/rate-limiter.mjs';
import { hasVaultKey } from './server/crypto-vault.mjs';
import { getKeyringStatus } from './server/keyring.mjs';
import { handleAuthAccountRoutes } from './server/auth-routes.mjs';
import { handleAiStrategyRoutes, mergeRemoteManagedAiView } from './server/ai-strategy-routes.mjs';
import { handleAdminRoutes } from './server/admin-routes.mjs';
import {
  detectHarnesses,
  installSkillToHarnesses,
  uninstallSkillFromHarness
} from './installer/harness-installer.mjs';
import {
  FEEDBACK_TAGS,
  IMMUTABLE_LAWS,
  STRATEGY_BOUNDS
} from './ai/strategy-schema.mjs';
import {
  CONTEXT_WINDOW_PRESETS,
  PROVIDER_PRESETS,
  REASONING_EFFORT_PRESETS,
  resolveActiveAiConfig,
  validateAiUpstreamUrl
} from './ai/provider.mjs';

const WEB_DIR = resolve(fileURLToPath(new URL('../web', import.meta.url)));
const DATA_DIR = resolve(fileURLToPath(new URL('./data', import.meta.url)));
const SERVER_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '1.0.0';
const SESSION_MAX_AGE_SEC = 30 * 86400;
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const SESSION_PURGE_INTERVAL_MS = 15 * 60 * 1000;
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const BUILTIN_TRUSTED_ORIGINS = new Set([
  'https://appassets.androidplatform.net',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost'
]);
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

/**
 * 读取 HTTP POST/PUT/DELETE 请求的 JSON 请求体，并强制校验最大字节上限（默认 2MB）。
 * 超限时抛出附带 statusCode=413 的错误，畸形 JSON 抛出附带 statusCode=400 的错误。
 *
 * @param {import('node:http').IncomingMessage} req HTTP 请求对象
 * @param {number} [maxBytes=2097152] 允许的最大请求体字节数
 * @returns {Promise<any>} 解析后的 JSON 数据
 */
function readJsonBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : DEFAULT_MAX_BODY_BYTES;
  return new Promise((resolveBody, rejectBody) => {
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > limit) {
      const err = new Error(`请求体超过大小限制（上限 ${Math.round(limit / 1024)} KB）`);
      err.statusCode = 413;
      req.resume();
      rejectBody(err);
      return;
    }

    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        chunks.length = 0;
        const err = new Error(`请求体超过大小限制（上限 ${Math.round(limit / 1024)} KB）`);
        err.statusCode = 413;
        rejectBody(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolveBody({}); return; }
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        const err = new Error('请求体不是合法的 JSON 格式');
        err.statusCode = 400;
        rejectBody(err);
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    });
  });
}

/**
 * 判断请求是否通过 HTTPS 到达（直连 TLS，或可信代理转发的 X-Forwarded-Proto）。
 *
 * @param {import('node:http').IncomingMessage} req HTTP 请求对象
 * @param {boolean} trustProxy 是否信任反向代理转发头
 * @returns {boolean} 是否为 HTTPS 请求
 */
function isSecureRequest(req, trustProxy) {
  if (req.socket && req.socket.encrypted) return true;
  if (!trustProxy) return false;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

/**
 * 提取请求来源 IP（仅在显式启用 trustProxy 时信任 X-Forwarded-For 首个地址，防止客户端伪造头绕过限流）。
 *
 * @param {import('node:http').IncomingMessage} req HTTP 请求对象
 * @param {boolean} trustProxy 是否信任反向代理转发头
 * @returns {string} 规范化后的客户端 IP 地址
 */
function extractClientIp(req, trustProxy) {
  let raw = '';
  if (trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').trim();
    if (forwarded) {
      raw = forwarded.split(',')[0].trim();
    }
  }
  if (!raw) {
    raw = String(req.socket?.remoteAddress || '127.0.0.1');
  }
  return raw.replace(/^::ffff:/, '');
}

/**
 * 基于请求 Origin 与白名单构造精细 CORS 响应头。
 * 始终放行回环地址（127.0.0.1 / localhost / [::1]）、Android WebView（https://appassets.androidplatform.net）、
 * Tauri 桌面壳、同源 Host 以及 YIJING_CORS_ORIGINS 白名单来源；未授权跨域不返回 Allow-Origin。
 *
 * @param {import('node:http').IncomingMessage} req HTTP 请求对象
 * @param {string[]} corsWhitelist 允许的跨域来源白名单
 * @returns {Record<string, string>} CORS 响应头字典
 */
function buildCorsHeaders(req, corsWhitelist = []) {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return {};

  const reqHost = String(req.headers.host || '').trim();
  const isSameHost = Boolean(reqHost) && (origin === `http://${reqHost}` || origin === `https://${reqHost}`);
  const allowed = LOOPBACK_ORIGIN_RE.test(origin)
    || BUILTIN_TRUSTED_ORIGINS.has(origin)
    || isSameHost
    || corsWhitelist.includes('*')
    || corsWhitelist.includes(origin);

  if (!allowed) {
    return { Vary: 'Origin' };
  }

  const allowCredentials = isSameHost
    || BUILTIN_TRUSTED_ORIGINS.has(origin)
    || corsWhitelist.includes(origin);

  return {
    'Access-Control-Allow-Origin': origin,
    ...(allowCredentials ? { 'Access-Control-Allow-Credentials': 'true' } : {}),
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Request-Id, X-Access-Pass',
    'Access-Control-Expose-Headers': 'X-Request-Id, Retry-After, X-RateLimit-Remaining, X-RateLimit-Reset, Content-Disposition',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    Vary: 'Origin'
  };
}

/**
 * 校验请求是否来自本机回环地址且同源（防跨站或同机恶意网页调用桌面本地高权限接口）。
 *
 * @param {import('node:http').IncomingMessage} req HTTP 请求对象
 * @param {{ allowTrustedOrigin?: boolean, allowSameOriginRead?: boolean }} [options] 额外校验选项
 * @returns {boolean} 通过校验返回 true
 */
function isLoopbackSameOriginRequest(req, { allowTrustedOrigin = false, allowSameOriginRead = false } = {}) {
  const remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  const host = String(req.headers.host || '').toLowerCase();
  const origin = req.headers.origin;
  if (!['127.0.0.1', '::1'].includes(remote) || !LOOPBACK_ORIGIN_RE.test(`http://${host}`)) {
    return false;
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    return false;
  }
  if (allowTrustedOrigin) {
    const trustedOrigin = origin === `http://${host}` || origin === `https://${host}` || BUILTIN_TRUSTED_ORIGINS.has(origin);
    const sameOriginRead = allowSameOriginRead && req.method === 'GET' && !origin && req.headers['sec-fetch-site'] === 'same-origin';
    return Boolean(trustedOrigin || sameOriginRead);
  }
  return !origin || origin === `http://${host}` || origin === `https://${host}`;
}

/**
 * 发送带 CORS 头的 JSON 响应。
 *
 * @param {import('node:http').ServerResponse} res HTTP 响应对象
 * @param {number} status HTTP 状态码
 * @param {object} payload 响应体对象
 * @param {Record<string, string>} [extraHeaders={}] 附加响应头（含 CORS / Set-Cookie）
 */
function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...extraHeaders,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

/**
 * 汇总当前租户生效的 AI 服务接入状态、托管策略与每日配额信息（严禁暴露明文 Key、上游地址或过时 maxOutputTokens/maxTokens 字段）。
 *
 * @param {object} db 数据库实例或租户作用域句柄
 * @returns {{ configured: boolean, provider: string|null, model: string, name: string, id: number|null, isLocalRule: boolean, contextWindow: number, reasoningEffort: string, source: 'personal'|'managed'|'env'|'none', isManaged: boolean, allowUserCustomAi: boolean, managedQuota: { dailyLimit: number, usedToday: number, remaining: number|null } }} AI 状态摘要
 */
function buildAiStatus(db) {
  const aiPolicy = db.getAiPolicy();
  const managedQuota = db.getManagedAiQuotaStatus();
  const active = resolveActiveAiConfig(db);
  if (!active) {
    return {
      configured: false,
      provider: null,
      model: '',
      name: '',
      id: null,
      isLocalRule: false,
      contextWindow: 1048576,
      reasoningEffort: 'auto',
      source: 'none',
      isManaged: false,
      allowUserCustomAi: Boolean(aiPolicy.allowUserCustomAi),
      managedQuota
    };
  }
  const preset = PROVIDER_PRESETS[active.provider] || PROVIDER_PRESETS.custom;
  const isLocalRule = active.provider === 'local-rule';
  const configured = !isLocalRule && (!preset.requiresApiKey || Boolean(active.apiKey));
  const isManaged = Boolean(active.isManaged || active.isGlobal || active.source === 'managed');
  const source = active.source || (isManaged ? 'managed' : 'personal');
  return {
    configured,
    provider: active.provider,
    model: active.model || '',
    name: active.name || '',
    id: active.id ?? null,
    isLocalRule,
    contextWindow: active.contextWindow,
    reasoningEffort: active.reasoningEffort,
    source,
    isManaged,
    allowUserCustomAi: Boolean(aiPolicy.allowUserCustomAi),
    managedQuota
  };
}

/**
 * 创建易学排盘、多租户 SQLite、账号认证、双向云同步、本机 Harness Skill 安装、企业级安全加固与 AI 直解 HTTP 服务实例。
 * 支持注入 dbPath、runtimeMode、cloudServerUrl、rateLimit、maxBodyBytes、corsOrigins 与 trustProxy，
 * 并在 server.close() 时清理后台定时器、执行 WAL checkpoint 并优雅关闭数据库。
 *
 * @param {object} [options] 服务配置选项
 * @param {string} [options.dbPath] 可选 SQLite 数据库文件路径
 * @param {'web-server'|'desktop'|'local-app'|'cloud-server'} [options.runtimeMode] 运行模式（默认 web-server；桌面启动器传 desktop；YIJING_SERVER_MODE=cloud 时为 cloud-server）
 * @param {string} [options.cloudServerUrl] 可选部署预配置云端同步服务器基址
 * @param {false|{ disabled?: boolean, windowMs?: number, authWindowMs?: number, authMax?: number, apiWindowMs?: number, apiMax?: number }} [options.rateLimit] 可选滑动窗口限流配置
 * @param {number} [options.maxBodyBytes=2097152] 单请求 JSON 体最大字节上限（默认 2MB）
 * @param {string|string[]} [options.corsOrigins] 可选 CORS 白名单来源（逗号分隔或数组，默认读 YIJING_CORS_ORIGINS）
 * @param {boolean} [options.trustProxy] 是否信任反向代理 X-Forwarded-For 头（默认读 YIJING_TRUST_PROXY）
 * @returns {import('node:http').Server} Node HTTP Server 实例（附带 server.db、server.runtimeMode 与 server.cloudServerUrl）
 */
export function createAppServer(options = {}) {
  const startedAtMs = Date.now();
  const rawEnvMode = String(process.env.YIJING_SERVER_MODE || '').trim();
  const envMode = rawEnvMode === 'cloud' || rawEnvMode === 'cloud-server'
    ? 'cloud-server'
    : (rawEnvMode === 'desktop' ? 'desktop' : (rawEnvMode === 'local-app' ? 'local-app' : 'web-server'));
  const runtimeMode = options.runtimeMode || envMode;
  if (runtimeMode === 'cloud-server') {
    if ((process.env.YIJING_ADMIN_PASSWORD || '').trim().length < 12) {
      throw new Error('云端服务要求配置至少 12 位的 YIJING_ADMIN_PASSWORD；现有账号不会被重置');
    }
  }
  const baseDbPath = options.dbPath || getDefaultDbPath();
  const supportsLocalHarnessInstall = runtimeMode === 'desktop' || runtimeMode === 'local-app';
  const configuredUrl = String(options.cloudServerUrl ?? process.env.YIJING_CLOUD_URL ?? '').trim().replace(/\/+$/, '');
  const defaultServerUrl = supportsLocalHarnessInstall && configuredUrl ? normalizeClientServerUrl(configuredUrl) : configuredUrl;
  const settingsPath = supportsLocalHarnessInstall ? getClientServerSettingsPath(baseDbPath) : null;
  const savedSettings = loadClientServerSettings(settingsPath);
  const baseServerUrl = savedSettings.baseServerUrl ?? (supportsLocalHarnessInstall ? getStoredDesktopServerUrl(baseDbPath) : null) ?? defaultServerUrl;
  let customServerUrl = savedSettings.serverUrl;
  let cloudServerUrl = customServerUrl ?? defaultServerUrl;
  const databases = new Map();
  const initialDbPath = supportsLocalHarnessInstall ? getClientServerDatabasePath(baseDbPath, baseServerUrl, cloudServerUrl) : baseDbPath;
  const initialDbKey = baseDbPath === ':memory:' ? cloudServerUrl : resolve(initialDbPath);
  let activeDb = createDatabase(initialDbPath);
  databases.set(initialDbKey, activeDb);
  if (settingsPath && savedSettings.baseServerUrl === null) {
    saveClientServerSettings(settingsPath, { serverUrl: customServerUrl, baseServerUrl });
  }
  const maxBodyBytes = Number(options.maxBodyBytes) > 0 ? Number(options.maxBodyBytes) : DEFAULT_MAX_BODY_BYTES;
  const trustProxy = options.trustProxy ?? (process.env.YIJING_TRUST_PROXY === '1' || process.env.YIJING_TRUST_PROXY === 'true');
  const rawCors = options.corsOrigins !== undefined ? options.corsOrigins : (process.env.YIJING_CORS_ORIGINS || '');
  const corsWhitelist = Array.isArray(rawCors)
    ? rawCors.map((s) => String(s || '').trim()).filter(Boolean)
    : String(rawCors || '').split(',').map((s) => s.trim()).filter(Boolean);

  const rlOpt = options.rateLimit;
  const rateLimitDisabled = rlOpt === false
    || rlOpt?.disabled === true
    || process.env.YIJING_DISABLE_RATE_LIMIT === '1'
    || process.env.YIJING_DISABLE_RATE_LIMIT === 'true';
  const defaultWindowMs = Number(rlOpt?.windowMs ?? process.env.YIJING_RATE_LIMIT_WINDOW_MS) || 60000;
  const authLimiter = rateLimitDisabled
    ? null
    : createRateLimiter({
      windowMs: Number(rlOpt?.authWindowMs) || defaultWindowMs,
      maxRequests: Number(rlOpt?.authMax ?? process.env.YIJING_RATE_LIMIT_AUTH_MAX) || 30
    });
  const apiLimiter = rateLimitDisabled
    ? null
    : createRateLimiter({
      windowMs: Number(rlOpt?.apiWindowMs) || defaultWindowMs,
      maxRequests: Number(rlOpt?.apiMax ?? process.env.YIJING_RATE_LIMIT_API_MAX) || 300
    });
  const accountLockMax = Math.max(1, Number(rlOpt?.accountLockMax ?? process.env.YIJING_LOGIN_LOCK_MAX) || 10);
  const accountLockWindowMs = Number(rlOpt?.accountLockWindowMs ?? process.env.YIJING_LOGIN_LOCK_WINDOW_MS) || 15 * 60 * 1000;
  const loginFailures = new Map();
  const inFlightManagedCalls = new Map();

  const checkAccountLoginLock = (keys, clientIp = '') => {
    if (rateLimitDisabled) return { locked: false, retryAfterSec: 0 };
    const now = Date.now();
    const ipSuffix = String(clientIp || '').trim();
    for (const rawKey of keys) {
      const k = String(rawKey || '').trim().toLowerCase();
      if (!k) continue;
      const scopedKey = ipSuffix ? `${k}@${ipSuffix}` : k;
      const entry = loginFailures.get(scopedKey);
      if (!entry) continue;
      if (entry.lockedUntil && entry.lockedUntil > now) {
        return { locked: true, retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)) };
      }
      if (now - entry.firstAt > accountLockWindowMs) {
        loginFailures.delete(scopedKey);
      }
    }
    return { locked: false, retryAfterSec: 0 };
  };

  const recordAccountLoginFailure = (keys, clientIp = '') => {
    if (rateLimitDisabled) return;
    const now = Date.now();
    const ipSuffix = String(clientIp || '').trim();
    if (loginFailures.size > 4096) {
      for (const [k, v] of loginFailures.entries()) {
        if ((!v.lockedUntil || v.lockedUntil <= now) && now - v.firstAt > accountLockWindowMs) {
          loginFailures.delete(k);
        }
      }
    }
    const uniqueKeys = new Set();
    for (const rawKey of keys) {
      const k = String(rawKey || '').trim().toLowerCase();
      if (k) uniqueKeys.add(ipSuffix ? `${k}@${ipSuffix}` : k);
    }
    for (const k of uniqueKeys) {
      const cur = loginFailures.get(k);
      if (!cur || now - cur.firstAt > accountLockWindowMs) {
        loginFailures.set(k, { count: 1, firstAt: now, lockedUntil: accountLockMax <= 1 ? now + accountLockWindowMs : 0 });
      } else {
        cur.count += 1;
        if (cur.count >= accountLockMax) {
          cur.lockedUntil = now + accountLockWindowMs;
        }
      }
    }
  };

  const clearAccountLoginFailures = (userOrKeys, clientIp = null) => {
    const keys = Array.isArray(userOrKeys)
      ? userOrKeys
      : [userOrKeys?.id, userOrKeys?.username, userOrKeys?.email];
    const ipSuffix = String(clientIp || '').trim();
    for (const rawKey of keys) {
      const k = String(rawKey || '').trim().toLowerCase();
      if (!k) continue;
      if (ipSuffix) {
        loginFailures.delete(`${k}@${ipSuffix}`);
        loginFailures.delete(k);
      } else {
        loginFailures.delete(k);
        const prefix = `${k}@`;
        for (const existingKey of loginFailures.keys()) {
          if (existingKey.startsWith(prefix)) loginFailures.delete(existingKey);
        }
      }
    }
  };

  const activeStreams = new Set();
  let activeMutations = 0;
  let switchingServer = false;
  const purgeTimer = setInterval(() => {
    for (const database of databases.values()) database.purgeExpiredSessions();
  }, SESSION_PURGE_INTERVAL_MS);
  purgeTimer.unref();

  const server = createServer(async (req, res) => {
    const incomingReqId = String(req.headers['x-request-id'] || '').trim();
    const requestId = /^[a-zA-Z0-9._-]{4,64}$/.test(incomingReqId) ? incomingReqId : randomUUID();
    const corsHeaders = buildCorsHeaders(req, corsWhitelist);
    const baseHeaders = {
      ...corsHeaders,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
      'X-Request-Id': requestId
    };
    const method = req.method;
    if (method === 'OPTIONS') {
      res.writeHead(204, baseHeaders);
      res.end();
      return;
    }

    let url;
    let pathname;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendJson(res, 400, { error: '请求地址或 Host 头格式非法' }, baseHeaders);
      return;
    }

    const clientIp = extractClientIp(req, trustProxy);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 240);
    const rateLimitHeaders = {};

    if (pathname.startsWith('/api/') && pathname !== '/api/health' && pathname !== '/api/ready') {
      const isAuthSensitive = (method === 'POST' && (pathname === '/api/auth/login' || pathname === '/api/auth/register' || pathname === '/api/auth/access-code/redeem' || pathname === '/api/account/clear-data'))
        || (method === 'DELETE' && pathname === '/api/account')
        || (method === 'GET' && pathname === '/api/auth/policy' && Boolean(url.searchParams.get('invite') || url.searchParams.get('inviteCode') || url.searchParams.get('code')));
      const limiter = isAuthSensitive ? authLimiter : apiLimiter;
      if (limiter) {
        const limitKey = `${isAuthSensitive ? 'auth' : 'api'}:${clientIp}`;
        const check = limiter.check(limitKey);
        rateLimitHeaders['X-RateLimit-Remaining'] = String(check.remaining);
        rateLimitHeaders['X-RateLimit-Reset'] = String(Math.ceil(check.resetAt / 1000));
        if (!check.allowed) {
          sendJson(res, 429, {
            error: `请求过于频繁，请在 ${check.retryAfterSec} 秒后重试`,
            retryAfterSec: check.retryAfterSec
          }, {
            ...baseHeaders,
            ...rateLimitHeaders,
            'Retry-After': String(check.retryAfterSec)
          });
          return;
        }
      }
    }

    const isNoStoreRoute = (pathname.startsWith('/api/auth/') && pathname !== '/api/auth/policy')
      || pathname === '/api/account'
      || pathname.startsWith('/api/account/')
      || pathname === '/api/ai/configs'
      || pathname === '/api/admin'
      || pathname.startsWith('/api/admin/');
    const replyJson = (status, payload, extra = {}) => sendJson(res, status, payload, {
      ...baseHeaders,
      ...rateLimitHeaders,
      ...(isNoStoreRoute ? { 'Cache-Control': 'no-store' } : {}),
      ...extra
    });
    const parseJsonBody = () => readJsonBody(req, maxBodyBytes);

    const isServerSettings = pathname === '/api/client/server';
    if (isServerSettings && (!supportsLocalHarnessInstall || !['GET', 'PUT'].includes(method))) {
      replyJson(404, { error: 'Not Found', path: pathname });
      return;
    }
    if (isServerSettings && !isLoopbackSameOriginRequest(req, { allowTrustedOrigin: true, allowSameOriginRead: true })) {
      replyJson(403, { error: '服务器设置仅允许本机同源客户端访问' });
      return;
    }
    // 本机库备份属于免登录的高权限接口，只允许桌面/本地运行版的回环同源请求
    if ((pathname === '/api/account/local-export' || pathname === '/api/account/local-import') && runtimeMode !== 'cloud-server') {
      if (!supportsLocalHarnessInstall || !isLoopbackSameOriginRequest(req)) {
        replyJson(403, { error: '本机数据备份仅允许桌面或本地运行版的回环同源请求' });
        return;
      }
    }
    const changingServer = isServerSettings && method === 'PUT';
    const mutating = supportsLocalHarnessInstall && !isServerSettings && pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(method);
    if ((changingServer || mutating) && switchingServer) {
      replyJson(409, { error: '服务器正在切换，请稍后重试', code: 'SERVER_BUSY' });
      return;
    }
    let trackedChangingServer = false;
    let trackedMutating = false;
    try {
      if (changingServer) {
        switchingServer = true;
        trackedChangingServer = true;
      }
      if (mutating) {
        activeMutations++;
        trackedMutating = true;
      }
      const db = activeDb;
      const authToken = extractAuthToken(req);
      const authUser = authToken ? db.getSessionUser(authToken) : null;
      const authPolicy = db.getAuthPolicy();
      const rawAccessPassToken = extractAccessPassToken(req);
      const accessPass = !authUser && authPolicy.allowAccessCode && rawAccessPassToken
        ? db.getAccessCodeSession(rawAccessPassToken)
        : null;
      const hasSiteAccess = !authPolicy.requireLoginToAccess || Boolean(authUser) || Boolean(accessPass);
      const ownerId = authUser ? authUser.id : (accessPass ? `guest_${accessPass.id}` : 'local');
      const scopedDb = db.forOwner(ownerId, authUser?.role);
      const allowPrivateAiUrl = runtimeMode !== 'cloud-server'
        || authUser?.role === 'admin'
        || process.env.YIJING_ALLOW_PRIVATE_AI_URLS === '1';
      const assertAllowedAiUrl = async (rawUrl, { requireDnsResolution = true } = {}) => {
        if (!String(rawUrl || '').trim()) return;
        await validateAiUpstreamUrl(rawUrl, { allowPrivate: allowPrivateAiUrl, requireDnsResolution });
      };

    const writeAudit = ({
      action,
      actorId = authUser?.id || null,
      actorUsername = authUser?.username || null,
      targetType = null,
      targetId = null,
      status = 'ok',
      detail = null
    }) => db.recordAuditLog({
      actorId,
      actorUsername,
      action,
      targetType,
      targetId,
      ip: clientIp,
      requestId,
      status,
      detail
    });

    // 桌面/本地运行版连接远端云端账号时，仅允许本机回环同源请求经由本地 sidecar 安全代理远端账号与管理接口
    const proxyRemoteSyncedRequest = async ({ bodyObj, onSuccess } = {}) => {
      if (authUser || !supportsLocalHarnessInstall || !isLoopbackSameOriginRequest(req)) {
        return false;
      }
      const curSync = db.getSyncState({ includeToken: true });
      if (!curSync?.connected || !curSync.remoteUrl || !curSync.authToken) {
        return false;
      }
      const targetUrl = `${curSync.remoteUrl.replace(/\/+$/, '')}${pathname}${url.search || ''}`;
      const proxyHeaders = {
        Accept: 'application/json',
        Authorization: `Bearer ${curSync.authToken}`
      };
      const fetchOpts = {
        method,
        headers: proxyHeaders,
        redirect: 'error',
        signal: AbortSignal.timeout(20000)
      };
      if (bodyObj !== undefined && method !== 'GET' && method !== 'HEAD') {
        proxyHeaders['Content-Type'] = 'application/json';
        fetchOpts.body = JSON.stringify(bodyObj);
      }
      const remoteRes = await fetch(targetUrl, fetchOpts);
      const rawText = await remoteRes.text();
      const trimmed = rawText.trim();
      const remoteData = trimmed.startsWith('{') || trimmed.startsWith('[') ? JSON.parse(rawText) : { error: trimmed || `HTTP ${remoteRes.status}` };
      if (!remoteRes.ok) {
        replyJson(remoteRes.status, remoteData && typeof remoteData === 'object' ? remoteData : { error: `远端请求失败 (HTTP ${remoteRes.status})` });
        return true;
      }
      const extraHeaders = {};
      const cd = remoteRes.headers.get('content-disposition');
      if (cd) extraHeaders['Content-Disposition'] = cd;
      const finalPayload = typeof onSuccess === 'function' ? (onSuccess(remoteData, curSync) ?? remoteData) : remoteData;
      replyJson(remoteRes.status, finalPayload, extraHeaders);
      return true;
    };

    const getDesktopRemoteSync = () => {
      if (authUser || !supportsLocalHarnessInstall || !isLoopbackSameOriginRequest(req)) return null;
      const curSync = db.getSyncState({ includeToken: true });
      if (!curSync?.connected || !curSync.remoteUrl || !curSync.authToken) return null;
      return curSync;
    };

    const fetchRemoteJsonSafe = async (curSync, remotePath, { method: reqMethod = 'GET', bodyObj, timeoutMs = 6000 } = {}) => {
      try {
        const headers = { Accept: 'application/json', Authorization: `Bearer ${curSync.authToken}` };
        const opts = { method: reqMethod, headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) };
        if (bodyObj !== undefined && reqMethod !== 'GET' && reqMethod !== 'HEAD') {
          headers['Content-Type'] = 'application/json';
          opts.body = JSON.stringify(bodyObj);
        }
        const remoteRes = await fetch(`${curSync.remoteUrl.replace(/\/+$/, '')}${remotePath}`, opts);
        const rawText = await remoteRes.text();
        const trimmed = rawText.trim();
        const data = trimmed.startsWith('{') || trimmed.startsWith('[') ? JSON.parse(rawText) : { error: trimmed || `HTTP ${remoteRes.status}` };
        return { ok: remoteRes.ok, status: remoteRes.status, data };
      } catch {
        return null;
      }
    };

      // 1. 生产探针、能力协商元数据与静态卦辞查询
      if (method === 'GET' && pathname === '/api/health') {
        const dbOk = db.ping();
        const activeStrategy = dbOk ? scopedDb.getActiveStrategy() : null;
        const encryptedVault = hasVaultKey();
        const keyring = getKeyringStatus();
        replyJson(dbOk ? 200 : 503, {
          ok: dbOk,
          status: dbOk ? 'healthy' : 'degraded',
          service: 'yijing-divination',
          version: SERVER_VERSION,
          protocolVersion: SYNC_PROTOCOL_VERSION,
          runtimeMode,
          uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
          serverTime: new Date().toISOString(),
          db: { ok: dbOk, encryptedVault },
          vault: { active: keyring.active, source: keyring.source },
          activeStrategyVersion: activeStrategy?.version ?? 1
        });
        return;
      }
      if (method === 'GET' && pathname === '/api/ready') {
        const dbOk = db.ping();
        const corpusOk = getMeta().hexagramsSummary.length === 64;
        const ready = dbOk && corpusOk;
        replyJson(ready ? 200 : 503, {
          ok: ready,
          ready,
          checks: { database: dbOk, corpus: corpusOk }
        });
        return;
      }
      if (isServerSettings) {
        let switched = false;
        if (changingServer) {
          const body = await parseJsonBody();
          if (!body || !Object.hasOwn(body, 'serverUrl')) throw new Error('请提供 serverUrl；null 表示恢复默认');
          const selectedUrl = body.serverUrl === null ? null : normalizeClientServerUrl(body.serverUrl);
          const nextCustomUrl = selectedUrl === defaultServerUrl ? null : selectedUrl;
          const nextUrl = nextCustomUrl ?? defaultServerUrl;
          switched = nextUrl !== cloudServerUrl;
          if (switched && (activeMutations > 0 || activeStreams.size > 0)) {
            replyJson(409, { error: '同步、写入或 AI 解读尚未完成，请稍后切换', code: 'SERVER_BUSY' });
            return;
          }
          const nextPath = getClientServerDatabasePath(baseDbPath, baseServerUrl, nextUrl);
          const nextKey = baseDbPath === ':memory:' ? nextUrl : resolve(nextPath);
          let nextDb = databases.get(nextKey);
          if (!nextDb) {
            nextDb = createDatabase(nextPath);
            databases.set(nextKey, nextDb);
          }
          saveClientServerSettings(settingsPath, { serverUrl: nextCustomUrl, baseServerUrl });
          if (switched) {
            for (const database of new Set([db, nextDb])) {
              database.clearSyncState();
              for (const user of database.listUsersAdmin()) database.revokeAllUserSessions(user.id);
            }
            activeDb = nextDb;
            server.db = nextDb;
          }
          customServerUrl = nextCustomUrl;
          cloudServerUrl = nextUrl;
          server.cloudServerUrl = cloudServerUrl;
        }
        replyJson(200, {
          defaultServerUrl, serverUrl: cloudServerUrl, customServerUrl,
          usesDefault: customServerUrl === null, sync: activeDb.getSyncState()
        }, { 'Cache-Control': 'no-store', ...(switched ? { 'Set-Cookie': buildSessionCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) } : {}) });
        return;
      }

      const isGateAllowedPath = pathname === '/api/meta'
        || pathname === '/api/auth/policy'
        || pathname === '/api/auth/me'
        || pathname === '/api/auth/login'
        || pathname === '/api/auth/register'
        || pathname === '/api/auth/logout'
        || pathname === '/api/auth/access-code/redeem'
        || pathname === '/api/auth/access-code/logout'
        || (method === 'POST' && pathname === '/api/sync/connect')
        || ((method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/') && !pathname.startsWith('/data/'));
      if (!hasSiteAccess && !isGateAllowedPath) {
        replyJson(401, {
          error: authPolicy.allowAccessCode ? '本站已开启访问控制，请先登录账号或输入访问码' : '本站已开启访问控制，请先登录账号',
          code: 'LOGIN_REQUIRED',
          allowAccessCode: Boolean(authPolicy.allowAccessCode)
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/announcements') {
        const remoteSync = getDesktopRemoteSync();
        if (remoteSync) {
          const remoteRes = await fetchRemoteJsonSafe(remoteSync, '/api/announcements', { timeoutMs: 5000 });
          const items = remoteRes?.ok && Array.isArray(remoteRes.data?.items) ? remoteRes.data.items : [];
          replyJson(200, { ok: true, items });
          return;
        }
        replyJson(200, { ok: true, items: db.listActiveAnnouncements({ user: authUser }) });
        return;
      }
      if (method === 'GET' && pathname === '/api/meta') {
        const vaultEncrypted = hasVaultKey();
        const requestOrigin = URL.canParse(req.headers.origin) ? new URL(req.headers.origin) : null;
        const forwardedProto = trustProxy ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() : '';
        const protocol = req.socket.encrypted || forwardedProto === 'https' ? 'https:' : 'http:';
        const browserServerUrl = requestOrigin && ['http:', 'https:'].includes(requestOrigin.protocol)
          && requestOrigin.host.toLowerCase() === url.host.toLowerCase()
          ? requestOrigin.origin : `${protocol}//${url.host}`;
        if (!hasSiteAccess) {
          replyJson(200, {
            ok: true,
            accessRequired: true,
            serverVersion: SERVER_VERSION,
            protocolVersion: SYNC_PROTOCOL_VERSION,
            runtimeMode,
            cloudServerUrl: supportsLocalHarnessInstall ? cloudServerUrl : browserServerUrl,
            ...(supportsLocalHarnessInstall ? { clientServer: {
              defaultServerUrl, serverUrl: cloudServerUrl, customServerUrl,
              usesDefault: customServerUrl === null, sync: db.getSyncState()
            } } : {}),
            auth: { authenticated: false, user: null },
            accessPass: null,
            policy: authPolicy,
            supportsLocalHarnessInstall,
            capabilities: {
              auth: true,
              sync: true,
              aiProxy: true,
              admin: true,
              accessCode: Boolean(authPolicy.allowAccessCode),
              localHarnessInstall: supportsLocalHarnessInstall,
              vaultEncrypted
            }
          });
          return;
        }
        const remoteSync = getDesktopRemoteSync();
        let announcements = db.listActiveAnnouncements({ user: authUser });
        let aiStatus = buildAiStatus(scopedDb);
        let aiPolicy = db.getAiPolicy();
        if (remoteSync) {
          const [remoteAnn, remoteAi] = await Promise.all([
            fetchRemoteJsonSafe(remoteSync, '/api/announcements', { timeoutMs: 4000 }),
            fetchRemoteJsonSafe(remoteSync, '/api/ai/configs', { timeoutMs: 4000 })
          ]);
          announcements = remoteAnn?.ok && Array.isArray(remoteAnn.data?.items) ? remoteAnn.data.items : [];
          if (remoteAi?.ok && remoteAi.data) {
            const merged = mergeRemoteManagedAiView(scopedDb, remoteAi.data, remoteSync.user, buildAiStatus);
            aiStatus = merged.aiStatus;
            aiPolicy = merged.aiPolicy;
          }
        }
        replyJson(200, {
          ...getMeta(),
          serverVersion: SERVER_VERSION,
          protocolVersion: SYNC_PROTOCOL_VERSION,
          runtimeMode,
          cloudServerUrl: supportsLocalHarnessInstall ? cloudServerUrl : browserServerUrl,
          ...(supportsLocalHarnessInstall ? { clientServer: {
            defaultServerUrl, serverUrl: cloudServerUrl, customServerUrl,
            usesDefault: customServerUrl === null, sync: db.getSyncState()
          } } : {}),
          auth: { authenticated: Boolean(authUser), user: authUser },
          accessPass,
          accessRequired: false,
          policy: authPolicy,
          aiPolicy,
          announcements,
          sync: db.getSyncState(),
          supportsLocalHarnessInstall,
          capabilities: {
            auth: true,
            sync: true,
            aiProxy: true,
            admin: true,
            accessCode: Boolean(authPolicy.allowAccessCode),
            localHarnessInstall: supportsLocalHarnessInstall,
            vaultEncrypted
          },
          feedbackTags: FEEDBACK_TAGS,
          providerPresets: PROVIDER_PRESETS,
          aiPresets: {
            contextWindows: CONTEXT_WINDOW_PRESETS,
            reasoningEfforts: REASONING_EFFORT_PRESETS
          },
          immutableLaws: IMMUTABLE_LAWS,
          strategyBounds: STRATEGY_BOUNDS,
          activeStrategy: scopedDb.getActiveStrategy(),
          aiStatus
        });
        return;
      }
      if (method === 'GET' && pathname === '/api/ai/presets') {
        replyJson(200, {
          ok: true,
          presets: PROVIDER_PRESETS,
          providerPresets: PROVIDER_PRESETS,
          contextWindows: CONTEXT_WINDOW_PRESETS,
          reasoningEfforts: REASONING_EFFORT_PRESETS
        });
        return;
      }
      if (method === 'GET' && pathname.startsWith('/api/hexagram/')) {
        const id = pathname.slice('/api/hexagram/'.length);
        replyJson(200, getHexagramDetail(id));
        return;
      }
      if (method === 'POST' && pathname === '/api/cast-step') {
        const body = await parseJsonBody();
        replyJson(200, castSingleStep(body.method || 'coins', body.linePosition ?? 1, body.seed));
        return;
      }
      if (method === 'POST' && pathname === '/api/classify') {
        const body = await parseJsonBody();
        const question = String(body.question || '').trim();
        replyJson(200, {
          classification: classifyQuestion(question),
          clarity: inspectQuestionClarity(question)
        });
        return;
      }

      const routeCtx = {
        req,
        res,
        url,
        method,
        pathname,
        db,
        scopedDb,
        authToken,
        authUser,
        authPolicy,
        rawAccessPassToken,
        accessPass,
        hasSiteAccess,
        ownerId,
        runtimeMode,
        trustProxy,
        clientIp,
        userAgent,
        requestId,
        supportsLocalHarnessInstall,
        baseHeaders,
        rateLimitHeaders,
        replyJson,
        parseJsonBody,
        writeAudit,
        proxyRemoteSyncedRequest,
        assertAllowedAiUrl,
        allowPrivateAiUrl,
        authLimiter,
        checkAccountLoginLock,
        recordAccountLoginFailure,
        clearAccountLoginFailures,
        activeStreams,
        inFlightManagedCalls,
        buildAiStatus,
        getDesktopRemoteSync,
        fetchRemoteJsonSafe,
        isSecureRequest,
        SERVER_VERSION,
        SESSION_MAX_AGE_SEC
      };

      // 2. 账号认证、注册策略、邀请码、多设备会话管理、个人数据治理与资料 API
      if (await handleAuthAccountRoutes(routeCtx)) return;

      // 3. 双向云同步与桌面本地数据库远端同步控制 API
      if (method === 'POST' && pathname === '/api/sync/merge') {
        if (!authUser) {
          replyJson(401, { error: '云端同步需要先登录账号' });
          return;
        }
        // 响应里可能含明文 API Key，只允许显式 Bearer，避免 Cookie + 跨端口页面读取
        if (!/^Bearer\s+\S+/i.test(String(req.headers.authorization || ''))) {
          replyJson(403, { error: '同步接口只接受 Bearer 令牌认证' });
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        const body = await parseJsonBody();
        const result = mergeSyncPayload(db, authUser.id, body);
        writeAudit({
          action: 'sync.merge',
          targetType: 'sync',
          targetId: authUser.id,
          detail: {
            protocolVersion: result.protocolVersion,
            pushed: result.stats.pushed,
            pulled: result.stats.pulled,
            idempotent: result.report.idempotent
          }
        });
        replyJson(200, result);
        return;
      }
      if (method === 'GET' && pathname === '/api/sync/status') {
        replyJson(200, { ok: true, runtimeMode, ...db.getSyncState() });
        return;
      }
      if (method === 'GET' && pathname === '/api/sync/snapshot') {
        if (!authUser) {
          replyJson(401, { error: '读取同步快照需要先登录账号' });
          return;
        }
        if (!/^Bearer\s+\S+/i.test(String(req.headers.authorization || ''))) {
          replyJson(403, { error: '同步接口只接受 Bearer 令牌认证' });
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        replyJson(200, { ok: true, changes: scopedDb.exportSyncSnapshot(null) });
        return;
      }
      if (method === 'POST' && ['/api/sync/connect', '/api/sync/preview', '/api/sync/run', '/api/sync/disconnect'].includes(pathname)) {
        if (!supportsLocalHarnessInstall || !isLoopbackSameOriginRequest(req)) {
          replyJson(403, { error: '仅桌面或本地运行版的回环同源请求可管理本机数据库同步' });
          return;
        }
      }
      if (method === 'POST' && pathname === '/api/sync/connect') {
        const body = await parseJsonBody();
        const result = await connectRemoteAccount(db, body);
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/sync/preview') {
        try {
          const conflicts = await previewRemoteSync(db);
          replyJson(200, { ok: true, conflicts });
        } catch (err) {
          replyJson(400, { ok: false, error: err.message });
        }
        return;
      }
      if (method === 'POST' && pathname === '/api/sync/run') {
        const body = await parseJsonBody();
        const conflictPolicy = body.conflictPolicy === 'local' || body.conflictPolicy === 'cloud' ? body.conflictPolicy : undefined;
        const rawKeys = body.conflictKeys && typeof body.conflictKeys === 'object' ? body.conflictKeys : null;
        const conflictKeys = rawKeys ? {
          readings: Array.isArray(rawKeys.readings) ? rawKeys.readings.slice(0, 1000).map(String) : [],
          verifications: Array.isArray(rawKeys.verifications) ? rawKeys.verifications.slice(0, 1000).map(String) : [],
          aiConfigs: Array.isArray(rawKeys.aiConfigs) ? rawKeys.aiConfigs.slice(0, 1000).map(String) : []
        } : undefined;
        const result = await syncLocalDbWithRemote(db, { conflictPolicy, conflictKeys });
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/sync/disconnect') {
        const body = await parseJsonBody();
        const cur = db.getSyncState({ includeToken: true });
        const sync = db.clearSyncState();
        if (cur.connected && cur.remoteUrl && cur.authToken && body.logoutRemote !== false) {
          await fetch(`${cur.remoteUrl.replace(/\/+$/, '')}/api/auth/logout`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${cur.authToken}` },
            redirect: 'error',
            signal: AbortSignal.timeout(5000)
          }).catch(() => {});
        }
        replyJson(200, { ok: true, sync });
        return;
      }

      // 文件操作仅允许从本机服务自身进入，不信任代理转发的来源。
      if (supportsLocalHarnessInstall && pathname.startsWith('/api/skill/')) {
        if (!isLoopbackSameOriginRequest(req)) {
          replyJson(403, { error: '本机 Skill 操作仅接受回环地址的同源请求' });
          return;
        }
      }

      // 4. 本机 AI Harness Skill 检测与一键安装/卸载 API
      if (method === 'GET' && pathname === '/api/skill/harnesses') {
        if (!supportsLocalHarnessInstall) {
          replyJson(200, {
            supported: false,
            reason: '仅桌面/本地运行版支持检测与安装本机 Harness Skill',
            harnesses: []
          });
          return;
        }
        replyJson(200, detectHarnesses({ cwd: process.cwd() }));
        return;
      }
      if (method === 'POST' && pathname === '/api/skill/install') {
        if (!supportsLocalHarnessInstall) {
          replyJson(400, { supported: false, error: '仅桌面/本地运行版支持检测与安装本机 Harness Skill' });
          return;
        }
        const body = await parseJsonBody();
        const result = installSkillToHarnesses({
          targets: body.targets,
          customDir: body.customDir,
          cwd: process.cwd(),
          runSelfcheck: body.runSelfcheck !== false
        });
        writeAudit({
          action: 'skill.install',
          targetType: 'skill',
          targetId: Array.isArray(body.targets) ? body.targets.join(',') : (body.customDir || String(body.targets || 'detected')),
          status: result.ok ? 'ok' : 'failed',
          detail: { installedCount: result.installedCount, failedCount: result.failedCount }
        });
        replyJson(200, result);
        return;
      }
      if ((method === 'POST' || method === 'DELETE') && pathname === '/api/skill/uninstall') {
        if (!supportsLocalHarnessInstall) {
          replyJson(400, { supported: false, error: '仅桌面/本地运行版支持卸载本机 Harness Skill' });
          return;
        }
        const body = await parseJsonBody();
        const targetId = body.targetId || body.target || body.id || url.searchParams.get('targetId') || url.searchParams.get('target') || '';
        const customDir = body.customDir || url.searchParams.get('customDir') || '';
        const result = uninstallSkillFromHarness({ targetId, customDir, cwd: process.cwd() });
        writeAudit({
          action: 'skill.uninstall',
          targetType: 'skill',
          targetId: result.id,
          detail: { removed: result.removed }
        });
        replyJson(200, result);
        return;
      }

      // 5. 排盘与离线卷宗 HTML 导出（云端模式未登录仅允许无状态排盘，本地运行版默认落库至 local）
      if (method === 'POST' && pathname === '/api/divine') {
        const body = await parseJsonBody();
        const activeStrategy = scopedDb.getActiveStrategy();
        const chart = divine({ ...body, strategy: body.strategy || activeStrategy });
        const canPersist = runtimeMode !== 'cloud-server' || Boolean(authUser || accessPass);
        const shouldSave = body.save !== false && canPersist;
        if (shouldSave) {
          scopedDb.saveReading(chart, activeStrategy?.id ?? chart.strategy?.id ?? null);
        }
        replyJson(200, { ...chart, saved: shouldSave });
        return;
      }
      if (method === 'POST' && pathname === '/api/export-html') {
        if (runtimeMode === 'cloud-server' && !authUser && !accessPass) {
          replyJson(401, { error: '云端服务模式请先登录账号或输入访问码' });
          return;
        }
        const body = await parseJsonBody();
        const stored = body?.chartId ? scopedDb.getReading(body.chartId) : null;
        const chartInput = body?.hexagrams ? body : (stored?.chart || body);
        const html = exportChartHtml(chartInput, {
          aiReading: body?.aiReading || null,
          interpretations: body?.interpretations || stored?.interpretations || [],
          verification: body?.verification || stored?.verification || null
        });
        res.writeHead(200, {
          ...baseHeaders,
          ...rateLimitHeaders,
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
          'Content-Length': Buffer.byteLength(html)
        });
        res.end(html);
        return;
      }

      // 云端服务模式对私密持久化数据接口强制要求登录认证（含访问码隔离访客会话）
      if (
        runtimeMode === 'cloud-server'
        && !authUser
        && !accessPass
        && (pathname.startsWith('/api/readings') || pathname === '/api/analytics' || pathname.startsWith('/api/ai/') || pathname.startsWith('/api/strategy/'))
      ) {
        replyJson(401, { error: '云端服务模式请先登录账号或输入访问码' });
        return;
      }

      // 6. SQLite 多租户卦簿、批量迁移、验卦与统计分析 API
      if (method === 'GET' && pathname === '/api/readings') {
        const result = scopedDb.listReadings({
          mode: url.searchParams.get('mode') || undefined,
          category: url.searchParams.get('category') || undefined,
          outcome: url.searchParams.get('outcome') || undefined,
          search: url.searchParams.get('search') || undefined,
          limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
          offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
        });
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/readings/import') {
        const body = await parseJsonBody();
        const items = Array.isArray(body) ? body : (body.items || body.readings);
        replyJson(200, scopedDb.importReadings(items));
        return;
      }
      const verifyMatch = pathname.match(/^\/api\/readings\/([^/]+)\/verify$/);
      if (method === 'PUT' && verifyMatch) {
        const chartId = verifyMatch[1];
        const body = await parseJsonBody();
        const timingMatch = body.timingMatch === 'on_time' ? 'exact' : body.timingMatch;
        const verification = scopedDb.upsertVerification(chartId, { ...body, timingMatch });
        const analytics = scopedDb.getVerificationAnalytics();
        replyJson(200, {
          verification,
          analytics,
          suggestOptimize: analytics.suggestOptimize
        });
        return;
      }
      const readingMatch = pathname.match(/^\/api\/readings\/([^/]+)$/);
      if (readingMatch) {
        const chartId = readingMatch[1];
        if (method === 'GET') {
          const detail = scopedDb.getReading(chartId);
          if (!detail) {
            replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
            return;
          }
          replyJson(200, detail);
          return;
        }
        if (method === 'DELETE') {
          const result = scopedDb.deleteReading(chartId);
          if (!result.deleted) {
            replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
            return;
          }
          replyJson(200, result);
          return;
        }
      }
      if (method === 'GET' && pathname === '/api/analytics') {
        replyJson(200, scopedDb.getVerificationAnalytics());
        return;
      }

      // 7 & 8. AI 服务配置、流式/同步直接解卦与策略版本管控 API
      if (await handleAiStrategyRoutes(routeCtx)) return;

      // 8.5 管理员后台 RBAC 鉴权、用户/数据管理与选定用户样本定向策略更新 API
      if (await handleAdminRoutes(routeCtx)) return;

      // 9. 托管静态 /data/*.json（供纯浏览器离线排盘引擎加载经文与干支规则）与 web/ 静态资源
      if (method === 'GET' && pathname.startsWith('/data/')) {
        const relData = pathname.slice('/data/'.length);
        const fullDataPath = resolve(DATA_DIR, normalize(relData));
        if (fullDataPath.startsWith(DATA_DIR) && extname(fullDataPath).toLowerCase() === '.json' && existsSync(fullDataPath) && statSync(fullDataPath).isFile()) {
          const content = readFileSync(fullDataPath);
          res.writeHead(200, {
            ...baseHeaders,
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': content.length
          });
          res.end(content);
          return;
        }
      }
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const fullPath = resolve(WEB_DIR, normalize(relPath));
        if (fullPath.startsWith(WEB_DIR) && existsSync(fullPath) && statSync(fullPath).isFile()) {
          const content = readFileSync(fullPath);
          const ext = extname(fullPath).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          const cacheHeaders = relPath === 'sw.js' ? { 'Cache-Control': 'no-cache' } : {};
          const cspHeaders = ext === '.html'
            ? {
                'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
              }
            : {};
          res.writeHead(200, {
            ...baseHeaders,
            ...cacheHeaders,
            ...cspHeaders,
            'Content-Type': mime,
            'Content-Length': content.length
          });
          res.end(content);
          return;
        }
      }

      replyJson(404, { error: 'Not Found', path: pathname });
    } catch (err) {
      const msg = err.message || '请求处理失败';
      const status = Number.isInteger(err.statusCode)
        ? err.statusCode
        : (msg.includes('已被注册') || msg.includes('已被其他账号使用')
          ? 409
          : (msg.includes('未找到')
            ? 404
            : (msg.includes('无权')
              ? 403
              : (msg.includes('请先登录') || msg.includes('会话已过期') ? 401 : 400))));
      if (!res.headersSent) {
        const extra = status === 413 ? { Connection: 'close' } : {};
        const errPayload = {
          error: msg,
          ...(err.code ? { code: err.code } : {}),
          ...(Array.isArray(err.conflicts) && err.conflicts.length ? { conflicts: err.conflicts } : {})
        };
        replyJson(status, errPayload, extra);
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally {
      if (trackedMutating) activeMutations--;
      if (trackedChangingServer) switchingServer = false;
    }
  });

  server.db = activeDb;
  server.runtimeMode = runtimeMode;
  server.cloudServerUrl = cloudServerUrl;
  const cleanupResources = () => {
    clearInterval(purgeTimer);
    authLimiter?.clear();
    apiLimiter?.clear();
    loginFailures.clear();
    inFlightManagedCalls.clear();
    for (const streamEntry of activeStreams) {
      streamEntry.abortController.abort();
      if (!streamEntry.res.writableEnded) streamEntry.res.end();
    }
    activeStreams.clear();
  };
  let finalized = false;
  const finalizeDb = () => {
    if (finalized) return;
    finalized = true;
    for (const database of databases.values()) {
      database.checkpointWal();
      database.close();
    }
  };
  const origClose = server.close.bind(server);
  server.close = (cb) => {
    cleanupResources();
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    return origClose((err) => {
      finalizeDb();
      if (typeof cb === 'function') cb(err);
    });
  };
  server.on('close', () => {
    cleanupResources();
    finalizeDb();
  });
  return server;
}

/**
 * 解析端口、主机、运行模式、云端同步地址与数据库路径并启动 HTTP 服务（默认 127.0.0.1:3864，模式 web-server）。
 *
 * @param {object} [options] 启动配置
 * @param {number} [options.port] 监听端口
 * @param {string} [options.host] 监听主机
 * @param {string} [options.dbPath] 可选 SQLite 数据库文件路径
 * @param {'web-server'|'desktop'|'local-app'|'cloud-server'} [options.runtimeMode] 可选服务运行模式
 * @param {string} [options.cloudServerUrl] 可选预配置云端服务器地址
 * @returns {import('node:http').Server} 运行中的服务实例
 */
export function startServer(options = {}) {
  const argv = process.argv.slice(2);
  let cliPort;
  let cliHost;
  let cliDbPath;
  let cliMode;
  let cliCloudUrl;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') cliPort = Number(argv[++i]);
    else if (argv[i].startsWith('--port=')) cliPort = Number(argv[i].slice(7));
    else if (argv[i] === '--host') cliHost = argv[++i];
    else if (argv[i].startsWith('--host=')) cliHost = argv[i].slice(7);
    else if (argv[i] === '--db') cliDbPath = argv[++i];
    else if (argv[i].startsWith('--db=')) cliDbPath = argv[i].slice(5);
    else if (argv[i] === '--mode') cliMode = argv[++i];
    else if (argv[i].startsWith('--mode=')) cliMode = argv[i].slice(7);
    else if (argv[i] === '--cloud-url') cliCloudUrl = argv[++i];
    else if (argv[i].startsWith('--cloud-url=')) cliCloudUrl = argv[i].slice(12);
  }
  const port = options.port ?? cliPort ?? Number(process.env.PORT || 3864);
  const host = options.host ?? cliHost ?? process.env.HOST ?? '127.0.0.1';
  const dbPath = options.dbPath ?? cliDbPath ?? getDefaultDbPath();
  const normalizedCliMode = cliMode === 'cloud' || cliMode === 'cloud-server'
    ? 'cloud-server'
    : (cliMode === 'desktop'
      ? 'desktop'
      : (cliMode === 'local-app'
        ? 'local-app'
        : (cliMode === 'web' || cliMode === 'web-server' ? 'web-server' : undefined)));
  const rawEnvMode = String(process.env.YIJING_SERVER_MODE || '').trim();
  const envMode = rawEnvMode === 'cloud' || rawEnvMode === 'cloud-server'
    ? 'cloud-server'
    : (rawEnvMode === 'desktop' ? 'desktop' : (rawEnvMode === 'local-app' ? 'local-app' : 'web-server'));
  const runtimeMode = options.runtimeMode ?? normalizedCliMode ?? envMode;
  const cloudServerUrl = options.cloudServerUrl ?? cliCloudUrl;

  const server = createAppServer({ dbPath, runtimeMode, cloudServerUrl });
  let shuttingDown = false;
  const handleShutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`收到 ${signal} 信号，正在等待活跃请求完成并刷盘关闭服务...`);
    const forceTimer = setTimeout(() => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      process.exit(0);
    }, 5000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.once('SIGTERM', () => handleShutdown('SIGTERM'));
  process.once('SIGINT', () => handleShutdown('SIGINT'));

  server.listen(port, host, () => {
    const keyring = getKeyringStatus();
    const vaultLabel = keyring.active ? keyring.source : (hasVaultKey() ? 'env' : '未启用');
    console.log(`yijing-divination v${SERVER_VERSION} 服务已启动：http://${host}:${port}（模式: ${runtimeMode}，SQLite: ${dbPath}，密钥环: ${vaultLabel}）`);
  });
  return server;
}

const isDirectRun = Boolean(process.argv[1]) && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  startServer();
}
