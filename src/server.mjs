import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { castSingleStep } from './core/casting.mjs';
import { classifyQuestion, divine, exportChartHtml, getHexagramDetail, getMeta, inspectQuestionClarity } from './core/divine.mjs';
import { createDatabase, getDefaultDbPath } from './db/database.mjs';
import { sanitizeSecretText } from './db/schema.mjs';
import {
  getClientServerDatabasePath,
  getClientServerSettingsPath,
  getStoredDesktopServerUrl,
  loadClientServerSettings,
  normalizeClientServerUrl,
  saveClientServerSettings
} from './server/client-server-settings.mjs';
import {
  buildAccessPassCookie,
  buildSessionCookie,
  DUMMY_PASSWORD_HASH,
  extractAccessPassToken,
  extractAuthToken,
  generateSessionToken,
  hashPassword,
  hashToken,
  validateAvatarUrl,
  validateEmail,
  validatePasswordStrength,
  validateUsername,
  verifyPassword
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
import {
  detectHarnesses,
  installSkillToHarnesses,
  uninstallSkillFromHarness
} from './installer/harness-installer.mjs';
import {
  computeStrategyDiff,
  DEFAULT_STRATEGY_CONFIG,
  FEEDBACK_TAGS,
  IMMUTABLE_LAWS,
  STRATEGY_BOUNDS,
  validateAndClampStrategyPatch
} from './ai/strategy-schema.mjs';
import {
  CONTEXT_WINDOW_PRESETS,
  PROVIDER_PRESETS,
  REASONING_EFFORT_PRESETS,
  fetchProviderModels,
  resolveActiveAiConfig,
  testAiConnection,
  validateAiUpstreamUrl
} from './ai/provider.mjs';
import { interpretReading } from './ai/interpreter.mjs';
import {
  applyAdminOptimizationProposal,
  applyOptimizationProposal,
  createManualStrategyProposal,
  rejectAdminOptimizationProposal,
  rejectOptimizationProposal,
  rollbackOptimizationProposal,
  runAdminManualStrategyDecision,
  runAdminTargetedOptimization,
  runStrategyOptimization
} from './ai/optimizer.mjs';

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
 * 向 SSE 响应流写入单条命名事件帧。
 *
 * @param {import('node:http').ServerResponse} res HTTP 响应对象
 * @param {string} event 事件名（meta / delta / done / error）
 * @param {object} data 事件载荷对象
 */
function sendSseEvent(res, event, data) {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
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
 * 合并本地个人 AI 配置与远端云端托管 AI 配置（桌面连远端模式专用），保证全局至多 1 条配置处于激活态且不泄露远端凭据。
 *
 * @param {object} scopedDb 本地租户数据库句柄
 * @param {object} remoteData 远端 GET /api/ai/configs 返回数据
 * @param {object|null} remoteUser 远端已连接账号信息
 * @returns {{ items: Array<object>, aiStatus: object, aiPolicy: object, managedQuota: object }} 合并后的配置列表与状态
 */
function mergeRemoteManagedAiView(scopedDb, remoteData, remoteUser) {
  const remotePolicy = remoteData?.aiPolicy || scopedDb.getAiPolicy();
  const managedQuota = remoteData?.managedQuota || scopedDb.getManagedAiQuotaStatus();
  const remoteForceManaged = remoteUser?.role !== 'admin' && remotePolicy.allowUserCustomAi === false;
  const localPersonal = scopedDb.listPrivateAiConfigs().map((c) => ({
    ...c,
    isGlobal: false,
    isManaged: false,
    readOnly: false
  }));
  const activePersonal = remoteForceManaged ? null : (localPersonal.find((c) => c.isActive) || null);
  const rawRemoteManaged = (Array.isArray(remoteData?.items) ? remoteData.items : [])
    .filter((c) => c && (c.isManaged || c.isGlobal))
    .map((c) => ({
      id: Number(c.id),
      name: String(c.name || ''),
      provider: String(c.provider || 'custom'),
      baseUrl: '',
      apiKey: '',
      hasApiKey: Boolean(c.hasApiKey),
      model: String(c.model || ''),
      contextWindow: Number(c.contextWindow || 1048576),
      reasoningEffort: String(c.reasoningEffort || 'auto'),
      description: String(c.description || ''),
      isActive: Boolean(c.isActive),
      isDefaultManaged: Boolean(c.isDefaultManaged),
      isGlobal: true,
      isManaged: true,
      readOnly: true,
      remoteManaged: true,
      managedScopeLabel: String(c.managedScopeLabel || '全员托管'),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt
    }));

  let activeRemoteManaged = null;
  if (!activePersonal && rawRemoteManaged.length > 0) {
    activeRemoteManaged = rawRemoteManaged.find((c) => c.isActive)
      || rawRemoteManaged.find((c) => c.isDefaultManaged)
      || rawRemoteManaged[0];
  }

  const mergedPersonal = localPersonal.map((c) => ({
    ...c,
    isActive: Boolean(activePersonal && c.id === activePersonal.id)
  }));
  const mergedManaged = rawRemoteManaged.map((c) => ({
    ...c,
    isActive: Boolean(activeRemoteManaged && c.id === activeRemoteManaged.id)
  }));

  let aiStatus;
  if (activePersonal) {
    aiStatus = {
      ...buildAiStatus(scopedDb),
      allowUserCustomAi: Boolean(remotePolicy.allowUserCustomAi),
      managedQuota
    };
  } else if (activeRemoteManaged) {
    const preset = PROVIDER_PRESETS[activeRemoteManaged.provider] || PROVIDER_PRESETS.custom;
    const isLocalRule = activeRemoteManaged.provider === 'local-rule';
    const configured = !isLocalRule && (!preset.requiresApiKey || Boolean(activeRemoteManaged.hasApiKey));
    aiStatus = {
      configured,
      provider: activeRemoteManaged.provider,
      model: activeRemoteManaged.model,
      name: activeRemoteManaged.name,
      id: activeRemoteManaged.id,
      isLocalRule,
      contextWindow: activeRemoteManaged.contextWindow,
      reasoningEffort: activeRemoteManaged.reasoningEffort,
      source: 'managed',
      isManaged: true,
      remoteManaged: true,
      allowUserCustomAi: Boolean(remotePolicy.allowUserCustomAi),
      managedQuota
    };
  } else {
    aiStatus = {
      ...buildAiStatus(scopedDb),
      allowUserCustomAi: Boolean(remotePolicy.allowUserCustomAi),
      managedQuota
    };
  }

  return {
    items: [...mergedPersonal, ...mergedManaged],
    aiStatus,
    aiPolicy: remotePolicy,
    managedQuota
  };
}

/**
 * 从不同大模型协议返回的 usage 对象中提取统一的输入、输出与总 token 数。
 *
 * @param {object|null|undefined} usage 上游模型用量对象
 * @returns {{ promptTokens: number|null, completionTokens: number|null, totalTokens: number|null }} 规范化 token 统计
 */
function extractUsageTokens(usage) {
  if (!usage || typeof usage !== 'object') {
    return { promptTokens: null, completionTokens: null, totalTokens: null };
  }
  const p = usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokenCount;
  const c = usage.completion_tokens ?? usage.output_tokens ?? usage.candidatesTokenCount;
  const t = usage.total_tokens ?? usage.totalTokenCount;
  const promptTokens = Number.isFinite(Number(p)) ? Math.round(Number(p)) : null;
  const completionTokens = Number.isFinite(Number(c)) ? Math.round(Number(c)) : null;
  const totalTokens = Number.isFinite(Number(t))
    ? Math.round(Number(t))
    : (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null);
  return { promptTokens, completionTokens, totalTokens };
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
            const merged = mergeRemoteManagedAiView(scopedDb, remoteAi.data, remoteSync.user);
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

      // 2. 账号认证、注册策略、邀请码、多设备会话管理、个人数据治理与资料 API
      if (method === 'GET' && pathname === '/api/auth/policy') {
        const policy = db.getAuthPolicy();
        const rawInvite = url.searchParams.get('invite') || url.searchParams.get('inviteCode') || url.searchParams.get('code') || '';
        const inspected = rawInvite.trim() ? db.inspectInvitation(rawInvite) : null;
        const invitePreview = inspected
          ? {
            code: inspected.code,
            valid: inspected.valid,
            reason: inspected.reason,
            autoApprove: inspected.autoApprove,
            role: inspected.role,
            inviterName: inspected.inviterName,
            boundEmail: inspected.boundEmail,
            remainingUses: inspected.remainingUses,
            expiresAt: inspected.expiresAt
          }
          : null;
        replyJson(200, { ok: true, policy, invitePreview });
        return;
      }
      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await parseJsonBody();
        const currentPolicy = db.getAuthPolicy();
        if (currentPolicy.registrationMode === 'closed') {
          replyJson(403, { error: '系统当前暂停开放注册，请联系管理员', code: 'REGISTRATION_CLOSED' });
          return;
        }
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const email = body.email && String(body.email).trim() ? String(body.email).trim() : null;
        const usernameError = validateUsername(username);
        if (usernameError) {
          replyJson(400, { error: usernameError });
          return;
        }
        const passwordError = validatePasswordStrength(password);
        if (passwordError) {
          replyJson(400, { error: passwordError });
          return;
        }
        const emailError = email ? validateEmail(email) : '';
        if (emailError) {
          replyJson(400, { error: emailError });
          return;
        }
        const { user, policy } = db.registerUserWithPolicy({
          username,
          email,
          displayName: body.displayName || username,
          password,
          inviteCode: body.inviteCode || '',
          registerNote: body.registerNote || '',
          auditMeta: { ip: clientIp, requestId }
        });
        if (user.status === 'pending') {
          writeAudit({
            action: 'auth.register_pending',
            actorId: user.id,
            actorUsername: user.username,
            targetType: 'user',
            targetId: user.id,
            detail: {
              registrationMode: policy.registrationMode,
              inviteCode: user.inviteCode,
              registerNote: user.registerNote
            }
          });
          replyJson(200, {
            ok: true,
            pendingApproval: true,
            status: 'pending',
            user,
            message: '注册申请已提交，请等待管理员审核通过后登录'
          });
          return;
        }
        const claimed = supportsLocalHarnessInstall && body.claimLocalData === true ? db.claimLocalDataToUser(user.id) : null;
        const { token, tokenHash } = generateSessionToken();
        const deviceLabel = body.deviceLabel || 'web';
        const session = db.createSession(user.id, { tokenHash, deviceLabel, ip: clientIp, userAgent });
        writeAudit({
          action: 'auth.register',
          actorId: user.id,
          actorUsername: user.username,
          targetType: 'user',
          targetId: user.id,
          detail: {
            sessionId: session.id,
            deviceLabel: session.deviceLabel,
            claimedLocalData: claimed !== null,
            inviteCode: user.inviteCode
          }
        });
        const secureCookie = isSecureRequest(req, trustProxy);
        if (rawAccessPassToken) db.revokeAccessCodeSession(rawAccessPassToken);
        const cookieHeaders = [buildSessionCookie(token, SESSION_MAX_AGE_SEC, { secure: secureCookie })];
        if (rawAccessPassToken) cookieHeaders.push(buildAccessPassCookie('', 0, { secure: secureCookie }));
        replyJson(
          200,
          { ok: true, pendingApproval: false, status: 'active', user, token, sessionId: session.id, claimed },
          { 'Set-Cookie': cookieHeaders.length > 1 ? cookieHeaders : cookieHeaders[0] }
        );
        return;
      }
      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await parseJsonBody();
        const account = String(body.account || body.username || body.email || '').trim();
        const password = String(body.password || '');
        const found = db.findUserByAccount(account);
        const lockKeys = found ? [found.id, found.username, found.email, account] : [account];
        const lockStatus = checkAccountLoginLock(lockKeys, clientIp);
        if (lockStatus.locked) {
          writeAudit({
            action: 'auth.login_locked',
            actorId: found?.id || null,
            actorUsername: found?.username || account || null,
            targetType: 'user',
            targetId: found?.id || null,
            status: 'failed',
            detail: { reason: 'account_locked', retryAfterSec: lockStatus.retryAfterSec }
          });
          replyJson(429, {
            error: `登录失败次数过多，该账号已临时锁定，请在 ${lockStatus.retryAfterSec} 秒后重试或联系管理员重置密码`,
            code: 'ACCOUNT_LOCKED',
            retryAfterSec: lockStatus.retryAfterSec
          }, { 'Retry-After': String(lockStatus.retryAfterSec) });
          return;
        }
        // 不管账号是否存在都执行一次 scrypt 校验，消除用户名探测时序侧信道
        const passwordMatched = verifyPassword(password, found ? found.passwordHash : DUMMY_PASSWORD_HASH);
        if (!found || !passwordMatched) {
          recordAccountLoginFailure(lockKeys, clientIp);
          writeAudit({
            action: 'auth.login_failed',
            actorId: found?.id || null,
            actorUsername: account || null,
            targetType: 'user',
            targetId: found?.id || null,
            status: 'failed',
            detail: { reason: 'invalid_credentials' }
          });
          replyJson(401, { error: '账号或密码错误' });
          return;
        }
        clearAccountLoginFailures(lockKeys, clientIp);
        if (found.status !== 'active') {
          const reasonMap = {
            pending: {
              reason: 'account_pending',
              code: 'ACCOUNT_PENDING',
              error: '您的账号正在等待管理员审核，审核通过后即可登录'
            },
            rejected: {
              reason: 'account_rejected',
              code: 'ACCOUNT_REJECTED',
              error: found.reviewNote
                ? `您的注册申请未通过审核：${found.reviewNote}`
                : '您的注册申请未通过审核，请联系管理员'
            }
          };
          const blocked = reasonMap[found.status] || {
            reason: 'account_disabled',
            code: 'ACCOUNT_DISABLED',
            error: '该账号已被管理员禁用，请联系系统管理员处理'
          };
          writeAudit({
            action: 'auth.login_failed',
            actorId: found.id,
            actorUsername: found.username,
            targetType: 'user',
            targetId: found.id,
            status: 'failed',
            detail: { reason: blocked.reason }
          });
          const payload = { error: blocked.error, code: blocked.code };
          if (found.status === 'rejected') payload.reviewNote = found.reviewNote || '';
          replyJson(403, payload);
          return;
        }
        db.recordUserLogin(found.id);
        const claimed = supportsLocalHarnessInstall && body.claimLocalData === true ? db.claimLocalDataToUser(found.id) : null;
        const { token, tokenHash } = generateSessionToken();
        const deviceLabel = body.deviceLabel || 'web';
        const session = db.createSession(found.id, { tokenHash, deviceLabel, ip: clientIp, userAgent });
        const user = db.getUserById(found.id);
        writeAudit({
          action: 'auth.login',
          actorId: user.id,
          actorUsername: user.username,
          targetType: 'session',
          targetId: session.id,
          detail: { deviceLabel, claimedLocalData: claimed !== null }
        });
        const secureCookie = isSecureRequest(req, trustProxy);
        if (rawAccessPassToken) db.revokeAccessCodeSession(rawAccessPassToken);
        const cookieHeaders = [buildSessionCookie(token, SESSION_MAX_AGE_SEC, { secure: secureCookie })];
        if (rawAccessPassToken) cookieHeaders.push(buildAccessPassCookie('', 0, { secure: secureCookie }));
        replyJson(
          200,
          { ok: true, user, token, sessionId: session.id, claimed },
          { 'Set-Cookie': cookieHeaders.length > 1 ? cookieHeaders : cookieHeaders[0] }
        );
        return;
      }
      if (method === 'POST' && pathname === '/api/auth/access-code/redeem') {
        const body = await parseJsonBody();
        const code = String(body.code || body.accessCode || '').trim();
        const redeemed = db.redeemAccessCode({ code, ip: clientIp, userAgent });
        if (rawAccessPassToken) db.revokeAccessCodeSession(rawAccessPassToken);
        writeAudit({
          action: 'auth.access_code_redeem',
          actorId: redeemed.accessPass.id,
          actorUsername: redeemed.accessPass.code,
          targetType: 'access_code',
          targetId: redeemed.accessPass.accessCodeId,
          detail: {
            code: redeemed.accessPass.code,
            usedCount: redeemed.accessPass.usedCount,
            maxUses: redeemed.accessPass.maxUses,
            remainingUses: redeemed.accessPass.remainingUses,
            expiresAt: redeemed.accessPass.expiresAt
          }
        });
        replyJson(
          200,
          { ok: true, accessPass: redeemed.accessPass, passToken: redeemed.passToken },
          { 'Set-Cookie': buildAccessPassCookie(redeemed.passToken, redeemed.maxAgeSec, { secure: isSecureRequest(req, trustProxy) }) }
        );
        return;
      }
      if (method === 'POST' && pathname === '/api/auth/access-code/logout') {
        if (rawAccessPassToken) {
          const del = db.revokeAccessCodeSession(rawAccessPassToken);
          if (accessPass || del.deleted) {
            writeAudit({
              action: 'auth.access_code_logout',
              actorId: accessPass?.id || null,
              actorUsername: accessPass?.code || null,
              targetType: 'access_code',
              targetId: accessPass?.accessCodeId || null
            });
          }
        }
        replyJson(200, { ok: true }, { 'Set-Cookie': buildAccessPassCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) });
        return;
      }
      if (method === 'POST' && pathname === '/api/auth/logout') {
        if (authToken) {
          const del = db.deleteSession(authToken);
          if (authUser || del.deleted) {
            writeAudit({
              action: 'auth.logout',
              targetType: 'user',
              targetId: authUser?.id || null
            });
          }
        }
        replyJson(200, { ok: true }, { 'Set-Cookie': buildSessionCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) });
        return;
      }
      if (method === 'GET' && pathname === '/api/auth/me') {
        if (await proxyRemoteSyncedRequest({
          onSuccess: (remoteData, curSync) => {
            if (remoteData.authenticated && remoteData.user) {
              db.setSyncState({ user: remoteData.user });
            }
            return {
              authenticated: Boolean(remoteData.authenticated),
              user: remoteData.user || (remoteData.authenticated ? curSync.user : null),
              stats: remoteData.stats || null,
              policy: remoteData.policy || db.getAuthPolicy(),
              runtimeMode,
              sync: db.getSyncState()
            };
          }
        })) return;
        const policy = db.getAuthPolicy();
        const stats = authUser ? db.getUserAccountStats(authUser.id, authUser.role) : null;
        replyJson(200, {
          authenticated: Boolean(authUser),
          user: authUser,
          accessPass,
          accessRequired: !hasSiteAccess,
          stats,
          policy,
          runtimeMode,
          sync: db.getSyncState()
        });
        return;
      }
      if (method === 'GET' && pathname === '/api/auth/sessions') {
        if (!authUser) {
          if (await proxyRemoteSyncedRequest()) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const items = db.listUserSessions(authUser.id, hashToken(authToken));
        replyJson(200, { items });
        return;
      }
      if (method === 'POST' && pathname === '/api/auth/sessions/revoke-others') {
        if (!authUser) {
          if (await proxyRemoteSyncedRequest({ bodyObj: {} })) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const revokedCount = db.revokeOtherUserSessions(authUser.id, hashToken(authToken));
        writeAudit({
          action: 'auth.sessions_revoke_others',
          targetType: 'user',
          targetId: authUser.id,
          detail: { revokedCount }
        });
        replyJson(200, { ok: true, revokedCount });
        return;
      }
      const sessionDeleteMatch = pathname.match(/^\/api\/auth\/sessions\/([^/]+)$/);
      if (method === 'DELETE' && sessionDeleteMatch) {
        if (!authUser) {
          if (await proxyRemoteSyncedRequest()) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const sessionId = sessionDeleteMatch[1];
        const result = db.revokeUserSession(authUser.id, sessionId, hashToken(authToken));
        writeAudit({
          action: 'auth.session_revoke',
          targetType: 'session',
          targetId: sessionId,
          detail: { revoked: result.revoked, revokedCurrent: result.revokedCurrent }
        });
        const extra = result.revokedCurrent
          ? { 'Set-Cookie': buildSessionCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) }
          : {};
        replyJson(200, { ok: true, revoked: result.revoked, revokedCurrent: result.revokedCurrent, sessionId }, extra);
        return;
      }
      if (method === 'GET' && pathname === '/api/account/security-logs') {
        if (!authUser) {
          if (await proxyRemoteSyncedRequest()) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 30;
        replyJson(200, { ok: true, items: db.listAccountSecurityLogs(authUser.id, { limit }) });
        return;
      }
      if (method === 'GET' && pathname === '/api/account/invites') {
        if (!authUser) {
          if (await proxyRemoteSyncedRequest()) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        replyJson(200, { ok: true, ...db.getAccountInvitesOverview(authUser.id, authUser.role) });
        return;
      }
      if (method === 'POST' && pathname === '/api/account/invites') {
        const body = await parseJsonBody();
        if (!authUser) {
          if (await proxyRemoteSyncedRequest({ bodyObj: body })) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const { invite, remainingQuota, unlimited } = db.createAccountInvite(authUser.id, authUser.role, body);
        writeAudit({
          action: 'invite.create',
          targetType: 'invitation',
          targetId: invite.id,
          detail: {
            code: invite.code,
            maxUses: invite.maxUses,
            autoApprove: invite.autoApprove,
            role: invite.role,
            scope: 'personal'
          }
        });
        replyJson(200, { ok: true, invite, remainingQuota, unlimited });
        return;
      }
      const accountInviteDeleteMatch = pathname.match(/^\/api\/account\/invites\/([^/]+)$/);
      if (method === 'DELETE' && accountInviteDeleteMatch) {
        if (!authUser) {
          if (await proxyRemoteSyncedRequest()) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const inviteId = accountInviteDeleteMatch[1];
        const { invite, deletedUnused } = db.revokeAccountInvite(authUser.id, inviteId);
        writeAudit({
          action: 'invite.revoke',
          targetType: 'invitation',
          targetId: inviteId,
          detail: { code: invite.code, deletedUnused, scope: 'personal' }
        });
        replyJson(200, { ok: true, invite });
        return;
      }
      if (method === 'GET' && pathname === '/api/account/export') {
        if (!authUser) {
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const includeKeys = url.searchParams.get('includeKeys') === '1';
        if (includeKeys) {
          // 明文 Key 只允许显式 Bearer 令牌读取，避免同机跨端口页面借 Cookie 跨源读取
          const bearerMatch = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
          const bearer = bearerMatch ? bearerMatch[1] : '';
          const bearerUser = bearer ? db.getSessionUser(bearer) : null;
          if (!bearerUser || bearerUser.id !== authUser.id) {
            replyJson(403, { error: '导出明文 API Key 必须使用 Bearer 令牌认证' });
            return;
          }
        }
        const bundle = db.exportAccountBundle(authUser.id, { includeKeys });
        const safeName = String(authUser.username || authUser.id).replace(/[^a-zA-Z0-9._-]/g, '_');
        const dateStamp = new Date().toISOString().slice(0, 10);
        writeAudit({
          action: 'account.export',
          targetType: 'user',
          targetId: authUser.id,
          detail: { readings: bundle.readings.length, strategies: bundle.strategies.length, includeKeys }
        });
        replyJson(200, bundle, {
          'Content-Disposition': `attachment; filename="yijing-account-${safeName}-${dateStamp}.json"`,
          'Cache-Control': 'no-store'
        });
        return;
      }
      if (method === 'POST' && pathname === '/api/account/import') {
        if (!authUser) {
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const body = await parseJsonBody();
        const imported = db.importAccountBundle(authUser.id, body);
        writeAudit({
          action: 'account.import',
          targetType: 'user',
          targetId: authUser.id,
          detail: imported
        });
        replyJson(200, { ok: true, imported });
        return;
      }
      // 桌面端本地库免登录备份：云端模式必须走带鉴权的 /api/account/export|import
      if (method === 'GET' && pathname === '/api/account/local-export' && runtimeMode !== 'cloud-server') {
        const includeKeys = url.searchParams.get('includeKeys') === '1';
        replyJson(200, db.exportAccountBundle(ownerId, { includeKeys }), { 'Cache-Control': 'no-store' });
        return;
      }
      if (method === 'POST' && pathname === '/api/account/local-import' && runtimeMode !== 'cloud-server') {
        const body = await parseJsonBody();
        replyJson(200, { ok: true, imported: db.importAccountBundle(ownerId, body) }, { 'Cache-Control': 'no-store' });
        return;
      }
      if (method === 'POST' && pathname === '/api/account/clear-data') {
        const body = await parseJsonBody();
        if (!authUser) {
          if (await proxyRemoteSyncedRequest({ bodyObj: body })) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const fullUser = db.getUserById(authUser.id, { includePasswordHash: true });
        if (!verifyPassword(String(body.password || ''), fullUser.passwordHash)) {
          replyJson(400, { error: '当前密码不正确，无法清理数据' });
          return;
        }
        const includeStrategies = body.includeStrategies === true;
        const cleared = db.clearUserData(authUser.id, { includeStrategies });
        writeAudit({
          action: 'account.clear_data',
          targetType: 'user',
          targetId: authUser.id,
          detail: { includeStrategies, cleared }
        });
        replyJson(200, { ok: true, cleared });
        return;
      }
      if (method === 'DELETE' && pathname === '/api/account') {
        const body = await parseJsonBody();
        if (!authUser) {
          if (await proxyRemoteSyncedRequest({
            bodyObj: body,
            onSuccess: (remoteData) => {
              db.clearSyncState();
              return remoteData;
            }
          })) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        const fullUser = db.getUserById(authUser.id, { includePasswordHash: true });
        if (!verifyPassword(String(body.password || ''), fullUser.passwordHash)) {
          replyJson(400, { error: '当前密码不正确，无法注销账号' });
          return;
        }
        const result = db.selfDeleteUser(authUser.id);
        clearAccountLoginFailures(fullUser);
        writeAudit({
          action: 'account.self_delete',
          actorId: authUser.id,
          actorUsername: authUser.username,
          targetType: 'user',
          targetId: authUser.id,
          detail: { username: result.username }
        });
        replyJson(200, { ok: true, deleted: true, username: result.username }, { 'Set-Cookie': buildSessionCookie('', 0, { secure: isSecureRequest(req, trustProxy) }) });
        return;
      }
      if (method === 'PUT' && pathname === '/api/auth/profile') {
        const body = await parseJsonBody();
        if (!authUser) {
          if (await proxyRemoteSyncedRequest({
            bodyObj: body,
            onSuccess: (remoteData) => {
              if (remoteData.user) db.setSyncState({ user: remoteData.user });
              return remoteData;
            }
          })) return;
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        let passwordHash;
        if (body.newPassword !== undefined && String(body.newPassword).length > 0) {
          if (authLimiter) {
            const pwdCheck = authLimiter.check(`auth:${clientIp}`);
            rateLimitHeaders['X-RateLimit-Remaining'] = String(pwdCheck.remaining);
            rateLimitHeaders['X-RateLimit-Reset'] = String(Math.ceil(pwdCheck.resetAt / 1000));
            if (!pwdCheck.allowed) {
              replyJson(429, {
                error: `修改密码操作过于频繁，请在 ${pwdCheck.retryAfterSec} 秒后重试`,
                retryAfterSec: pwdCheck.retryAfterSec
              }, {
                'Retry-After': String(pwdCheck.retryAfterSec)
              });
              return;
            }
          }
          const newPwd = String(body.newPassword);
          const passwordError = validatePasswordStrength(newPwd);
          if (passwordError) {
            replyJson(400, { error: passwordError });
            return;
          }
          const fullUser = db.getUserById(authUser.id, { includePasswordHash: true });
          if (!verifyPassword(String(body.currentPassword || ''), fullUser.passwordHash)) {
            replyJson(400, { error: '当前密码不正确' });
            return;
          }
          passwordHash = hashPassword(newPwd);
        }
        const emailError = body.email !== undefined && String(body.email || '').trim()
          ? validateEmail(String(body.email).trim())
          : '';
        if (emailError) {
          replyJson(400, { error: emailError });
          return;
        }
        const avatarError = body.avatarUrl !== undefined
          ? validateAvatarUrl(body.avatarUrl)
          : '';
        if (avatarError) {
          replyJson(400, { error: avatarError });
          return;
        }
        const updated = db.updateUserProfile(authUser.id, {
          displayName: body.displayName,
          email: body.email,
          bio: body.bio,
          avatarUrl: body.avatarUrl,
          passwordHash
        });
        let revokedOtherCount = 0;
        if (body.revokeOtherSessions === true) {
          revokedOtherCount = db.revokeOtherUserSessions(authUser.id, hashToken(authToken));
          writeAudit({
            action: 'auth.sessions_revoke_others',
            targetType: 'user',
            targetId: authUser.id,
            detail: { revokedCount: revokedOtherCount, source: 'profile_update' }
          });
        }
        const changedFields = [];
        if (body.displayName !== undefined && updated.displayName !== authUser.displayName) changedFields.push('displayName');
        if (body.email !== undefined && updated.email !== authUser.email) changedFields.push('email');
        if (body.bio !== undefined && updated.bio !== authUser.bio) changedFields.push('bio');
        if (body.avatarUrl !== undefined && updated.avatarUrl !== authUser.avatarUrl) changedFields.push('avatarUrl');
        if (changedFields.length > 0) {
          writeAudit({
            action: 'auth.profile_update',
            targetType: 'user',
            targetId: authUser.id,
            detail: { fields: changedFields }
          });
        }
        if (passwordHash) {
          writeAudit({
            action: 'auth.password_change',
            targetType: 'user',
            targetId: authUser.id,
            detail: { revokedOtherCount }
          });
        }
        replyJson(200, { ok: true, user: updated, revokedOtherCount });
        return;
      }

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

      // 7. AI 服务配置、连通性探测与实时流式/同步直接解卦 API
      const buildUserAiResponse = async (extra = {}) => {
        const remoteSync = getDesktopRemoteSync();
        if (remoteSync) {
          const remoteRes = await fetchRemoteJsonSafe(remoteSync, '/api/ai/configs', { timeoutMs: 5000 });
          if (remoteRes?.ok && remoteRes.data) {
            const merged = mergeRemoteManagedAiView(scopedDb, remoteRes.data, remoteSync.user);
            return {
              ...extra,
              items: merged.items,
              configs: merged.items,
              aiStatus: merged.aiStatus,
              aiPolicy: merged.aiPolicy,
              managedQuota: merged.managedQuota
            };
          }
        }
        const items = scopedDb.listAiConfigs();
        return {
          ...extra,
          items,
          configs: items,
          aiStatus: buildAiStatus(scopedDb),
          aiPolicy: db.getAiPolicy(),
          managedQuota: scopedDb.getManagedAiQuotaStatus()
        };
      };
      if (method === 'GET' && pathname === '/api/ai/configs') {
        const payload = await buildUserAiResponse({
          presets: PROVIDER_PRESETS,
          aiPresets: {
            contextWindows: CONTEXT_WINDOW_PRESETS,
            reasoningEfforts: REASONING_EFFORT_PRESETS
          }
        });
        replyJson(200, payload);
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/configs') {
        if (scopedDb.isForceManaged()) {
          replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许自行配置个人 AI 服务', code: 'CUSTOM_AI_DISABLED' });
          return;
        }
        const body = await parseJsonBody();
        delete body.ownerId;
        if (body?.provider !== 'local-rule' && body?.baseUrl) {
          await assertAllowedAiUrl(body.baseUrl, { requireDnsResolution: false });
        }
        const config = scopedDb.upsertAiConfig(body);
        replyJson(200, await buildUserAiResponse({ config }));
        return;
      }
      const aiActivateMatch = pathname.match(/^\/api\/ai\/configs\/(\d+)\/activate$/);
      if (method === 'POST' && aiActivateMatch) {
        const body = await parseJsonBody();
        const remoteSync = body?.remoteManaged === true ? getDesktopRemoteSync() : null;
        if (remoteSync) {
          scopedDb.deactivatePersonalAiConfigs();
          const remoteRes = await fetchRemoteJsonSafe(remoteSync, `/api/ai/configs/${aiActivateMatch[1]}/activate`, {
            method: 'POST',
            bodyObj: {},
            timeoutMs: 10000
          });
          if (!remoteRes) {
            replyJson(502, { error: '无法连接远端服务器，请检查网络连接' });
            return;
          }
          if (!remoteRes.ok) {
            replyJson(remoteRes.status, remoteRes.data || { error: `远端激活失败 (HTTP ${remoteRes.status})` });
            return;
          }
          const merged = mergeRemoteManagedAiView(scopedDb, remoteRes.data, remoteSync.user);
          replyJson(200, {
            config: remoteRes.data?.config ? { ...remoteRes.data.config, baseUrl: '', apiKey: '', remoteManaged: true } : null,
            items: merged.items,
            aiStatus: merged.aiStatus,
            aiPolicy: merged.aiPolicy,
            managedQuota: merged.managedQuota
          });
          return;
        }
        const config = scopedDb.activateAiConfig(Number(aiActivateMatch[1]));
        replyJson(200, await buildUserAiResponse({ config }));
        return;
      }
      const aiDeleteMatch = pathname.match(/^\/api\/ai\/configs\/(\d+)$/);
      if (method === 'DELETE' && aiDeleteMatch) {
        const result = scopedDb.deleteAiConfig(Number(aiDeleteMatch[1]));
        if (!result.deleted) {
          replyJson(404, { error: `未找到 AI 配置 ID: ${aiDeleteMatch[1]}` });
          return;
        }
        replyJson(200, await buildUserAiResponse(result));
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/models') {
        const body = await parseJsonBody();
        if (body?.remoteManaged === true) {
          replyJson(403, { error: '统一托管 AI 通道不支持普通用户拉取上游模型列表' });
          return;
        }
        if (scopedDb.isForceManaged()) {
          replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许拉取自定义模型列表', code: 'CUSTOM_AI_DISABLED' });
          return;
        }
        const refId = body?.id ?? body?.configId;
        if (refId && db.getGlobalAiConfigById(refId)) {
          replyJson(403, { error: '统一托管 AI 通道不支持普通用户拉取上游模型列表' });
          return;
        }
        const hasOverride = body && (refId || body.provider || body.baseUrl || body.apiKey || body.name);
        const overrideTarget = hasOverride
          ? (refId && !(body.provider || body.baseUrl || body.apiKey)
            ? refId
            : { ...body, id: refId })
          : undefined;
        const targetConfig = resolveActiveAiConfig(scopedDb, overrideTarget);
        if (targetConfig && (targetConfig.isManaged || targetConfig.isGlobal)) {
          replyJson(403, { error: '统一托管 AI 通道不支持普通用户拉取上游模型列表' });
          return;
        }
        if (targetConfig && targetConfig.provider !== 'local-rule' && targetConfig.baseUrl) {
          await assertAllowedAiUrl(targetConfig.baseUrl, { requireDnsResolution: true });
        }
        const result = await fetchProviderModels(targetConfig);
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/test') {
        const body = await parseJsonBody();
        const remoteSync = body?.remoteManaged === true ? getDesktopRemoteSync() : null;
        if (remoteSync) {
          const remoteRes = await fetchRemoteJsonSafe(remoteSync, '/api/ai/test', {
            method: 'POST',
            bodyObj: { id: body.id ?? body.configId },
            timeoutMs: 25000
          });
          if (!remoteRes) {
            replyJson(502, { ok: false, error: '无法连接远端服务器，请检查网络连接' });
            return;
          }
          replyJson(remoteRes.status, remoteRes.data);
          return;
        }
        const refId = body?.id ?? body?.configId;
        const forceManaged = scopedDb.isForceManaged();
        if (refId) {
          const scopedFound = scopedDb.getAiConfigById(refId);
          if (!scopedFound && db.getGlobalAiConfigById(refId)) {
            replyJson(403, { error: '无权访问该托管 AI 配置或该服务已停用' });
            return;
          }
          if (forceManaged && scopedFound && !scopedFound.isManaged && !scopedFound.isGlobal) {
            replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许测试个人 AI 配置', code: 'CUSTOM_AI_DISABLED' });
            return;
          }
        } else if (forceManaged && body && (body.provider || body.baseUrl || body.apiKey || body.model)) {
          replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许测试自定义 AI 配置', code: 'CUSTOM_AI_DISABLED' });
          return;
        }
        const hasOverride = body && (refId || body.provider || body.baseUrl || body.model || body.name);
        const overrideTarget = hasOverride
          ? (refId ? (body.provider || body.baseUrl || body.model ? { ...body, id: refId } : refId) : body)
          : undefined;
        const targetConfig = resolveActiveAiConfig(scopedDb, overrideTarget);
        if (targetConfig && !targetConfig.isManaged && !targetConfig.isGlobal && targetConfig.provider !== 'local-rule' && targetConfig.baseUrl) {
          await assertAllowedAiUrl(targetConfig.baseUrl, { requireDnsResolution: true });
        }
        const result = await testAiConnection(targetConfig);
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/interpret') {
        const body = await parseJsonBody();
        const remoteSync = getDesktopRemoteSync();
        const hasLocalActive = Boolean(scopedDb.getActiveAiConfig());
        const shouldProxyRemoteInterpret = Boolean(
          remoteSync && (
            body.remoteManaged === true
            || (!hasLocalActive && !body.aiConfig && !body.aiConfigId)
          )
        );
        if (shouldProxyRemoteInterpret) {
          const localReading = !body.chart && body.chartId ? scopedDb.getReading(body.chartId) : null;
          const proxyBody = {
            chartId: body.chartId,
            chart: body.chart || localReading?.chart,
            followUpQuestion: body.followUpQuestion || '',
            stream: body.stream === true,
            allowLocalFallback: Boolean(body.allowLocalFallback),
            ...(body.remoteManaged === true && (body.aiConfigId || body.aiConfig?.id)
              ? { aiConfigId: body.aiConfigId ?? body.aiConfig.id }
              : {})
          };
          const persistRemoteInterpretLocally = (donePayload) => {
            const targetChartId = donePayload?.chartId || proxyBody.chartId;
            if (!targetChartId || !scopedDb.getReading(targetChartId)) return;
            const existingIds = new Set(scopedDb.listInterpretations(targetChartId).map((i) => i.clientUid).filter(Boolean));
            const followUp = String(proxyBody.followUpQuestion || '').trim();
            if (followUp && Array.isArray(donePayload.history)) {
              for (const item of donePayload.history) {
                if (item?.clientUid && !existingIds.has(item.clientUid)) {
                  scopedDb.saveInterpretation({
                    chartId: targetChartId,
                    role: item.role,
                    content: item.content,
                    providerName: item.providerName || '',
                    model: item.model || '',
                    strategyVersionId: null,
                    promptSnapshot: item.promptSnapshot ?? null,
                    usage: item.usage ?? null,
                    clientUid: item.clientUid
                  });
                  existingIds.add(item.clientUid);
                }
              }
            } else if (donePayload.interpretationRecord?.clientUid && !existingIds.has(donePayload.interpretationRecord.clientUid)) {
              const rec = donePayload.interpretationRecord;
              scopedDb.saveInterpretation({
                chartId: targetChartId,
                role: rec.role || 'assistant',
                content: rec.content,
                providerName: rec.providerName || donePayload.provider || '',
                model: rec.model || donePayload.model || '',
                strategyVersionId: null,
                promptSnapshot: rec.promptSnapshot ?? null,
                usage: rec.usage ?? null,
                clientUid: rec.clientUid
              });
            }
          };

          const abortController = new AbortController();
          const timeoutSignal = AbortSignal.timeout(120000);
          const signal = AbortSignal.any([timeoutSignal, abortController.signal]);
          let remoteRes;
          try {
            remoteRes = await fetch(`${remoteSync.remoteUrl.replace(/\/+$/, '')}/api/ai/interpret`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: body.stream === true ? 'text/event-stream' : 'application/json',
                Authorization: `Bearer ${remoteSync.authToken}`
              },
              body: JSON.stringify(proxyBody),
              redirect: 'error',
              signal
            });
          } catch (err) {
            if (!body.allowLocalFallback) {
              replyJson(502, { error: `无法连接远端托管 AI 服务: ${sanitizeSecretText(err.message)}` });
              return;
            }
            remoteRes = null;
          }

          if (remoteRes) {
            if (!remoteRes.ok) {
              const rawText = await remoteRes.text();
              const trimmed = rawText.trim();
              const errData = trimmed.startsWith('{') ? JSON.parse(rawText) : { error: sanitizeSecretText(trimmed) || `远端解卦失败 (HTTP ${remoteRes.status})` };
              replyJson(remoteRes.status, errData);
              return;
            }
            if (body.stream === true) {
              res.writeHead(200, {
                ...baseHeaders,
                ...rateLimitHeaders,
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                Connection: 'keep-alive',
                'X-Accel-Buffering': 'no'
              });
              const streamEntry = { res, abortController };
              activeStreams.add(streamEntry);
              const handleClientAbort = () => {
                if (!res.writableEnded) abortController.abort();
              };
              req.on('aborted', handleClientAbort);
              res.on('close', handleClientAbort);
              const reader = remoteRes.body.getReader();
              const decoder = new TextDecoder('utf-8');
              let sseBuf = '';
              let currentEvent = '';
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (!res.writableEnded) res.write(value);
                  sseBuf += decoder.decode(value, { stream: true });
                  const lines = sseBuf.split(/\r?\n/);
                  sseBuf = lines.pop() ?? '';
                  for (const line of lines) {
                    if (line.startsWith('event:')) currentEvent = line.slice(6).trim();
                    else if (line.startsWith('data:') && currentEvent === 'done') {
                      try {
                        persistRemoteInterpretLocally(JSON.parse(line.slice(5).trim()));
                      } catch {}
                    } else if (!line.trim()) {
                      currentEvent = '';
                    }
                  }
                }
              } catch (err) {
                if (!abortController.signal.aborted && err?.name !== 'AbortError') {
                  sendSseEvent(res, 'error', { error: sanitizeSecretText(err.message || '远端流式解卦中断') });
                }
              } finally {
                activeStreams.delete(streamEntry);
                req.off('aborted', handleClientAbort);
                res.off('close', handleClientAbort);
                if (!res.writableEnded) res.end();
              }
              return;
            }
            const remoteData = await remoteRes.json();
            persistRemoteInterpretLocally(remoteData);
            replyJson(200, remoteData);
            return;
          }
        }

        const forceManaged = scopedDb.isForceManaged();
        if (forceManaged) {
          if (body.aiConfig && typeof body.aiConfig === 'object') {
            replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许传入自定义 AI 配置', code: 'CUSTOM_AI_DISABLED' });
            return;
          }
          if (body.aiConfigId) {
            const target = scopedDb.getAiConfigById(body.aiConfigId);
            if (target && !target.isManaged && !target.isGlobal) {
              replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许使用个人 AI 配置', code: 'CUSTOM_AI_DISABLED' });
              return;
            }
          }
        }
        if (body.aiConfigId && !scopedDb.getAiConfigById(body.aiConfigId) && db.getGlobalAiConfigById(body.aiConfigId)) {
          replyJson(403, { error: '无权使用该托管 AI 配置或该服务已停用' });
          return;
        }

        const aiConfigOverride = body.aiConfigId ?? body.aiConfig;
        const resolvedTarget = resolveActiveAiConfig(scopedDb, aiConfigOverride);
        const isManagedCall = Boolean(
          resolvedTarget
          && (resolvedTarget.isManaged || resolvedTarget.isGlobal || resolvedTarget.source === 'managed')
          && resolvedTarget.provider !== 'local-rule'
        );
        if (!isManagedCall && resolvedTarget && resolvedTarget.provider !== 'local-rule' && resolvedTarget.baseUrl) {
          await assertAllowedAiUrl(resolvedTarget.baseUrl, { requireDnsResolution: true });
        }
        const aiPolicy = db.getAiPolicy();
        let reservedManagedSlot = false;
        const releaseManagedSlot = () => {
          if (!reservedManagedSlot) return;
          reservedManagedSlot = false;
          const next = (inFlightManagedCalls.get(ownerId) || 0) - 1;
          if (next > 0) inFlightManagedCalls.set(ownerId, next);
          else inFlightManagedCalls.delete(ownerId);
        };
        if (isManagedCall && authUser?.role !== 'admin' && aiPolicy.dailyLimitPerUser > 0) {
          const quota = scopedDb.getManagedAiQuotaStatus();
          const inFlight = inFlightManagedCalls.get(ownerId) || 0;
          if (quota.dailyLimit > 0 && (quota.usedToday + inFlight) >= quota.dailyLimit) {
            replyJson(429, {
              code: 'MANAGED_AI_QUOTA_EXCEEDED',
              quota: { ...quota, remaining: Math.max(0, quota.dailyLimit - quota.usedToday) },
              error: `今日统一托管 AI 额度已用完（${quota.usedToday}/${quota.dailyLimit}），请明日再试`
            });
            return;
          }
          inFlightManagedCalls.set(ownerId, inFlight + 1);
          reservedManagedSlot = true;
        }

        const usageAction = String(body.followUpQuestion || '').trim() ? 'followup' : 'interpret';
        const formatInterpretResult = (resObj) => ({
          ...resObj,
          isManaged: isManagedCall && !resObj.usedFallback,
          managedQuota: scopedDb.getManagedAiQuotaStatus(),
          interpretationRecord: resObj.interpretation,
          interpretation: typeof resObj.interpretation === 'object' && resObj.interpretation
            ? resObj.interpretation.content
            : String(resObj.interpretation || '')
        });
        const logInterpretSuccess = (resObj) => {
          if (resObj.usedFallback) return;
          const tokens = extractUsageTokens(resObj.interpretation?.usage);
          db.recordAiUsageLog({
            userId: ownerId,
            configId: resolvedTarget?.id ?? null,
            configName: resolvedTarget?.name || '',
            isManaged: isManagedCall,
            action: usageAction,
            provider: resObj.provider || resolvedTarget?.provider || '',
            model: resObj.model || resolvedTarget?.model || '',
            status: 'ok',
            latencyMs: resObj.latencyMs || 0,
            ...tokens,
            errorMessage: ''
          });
        };
        const logInterpretError = (startedMs, err) => {
          if (!resolvedTarget || resolvedTarget.provider === 'local-rule') return;
          db.recordAiUsageLog({
            userId: ownerId,
            configId: resolvedTarget.id ?? null,
            configName: resolvedTarget.name || '',
            isManaged: isManagedCall,
            action: usageAction,
            provider: resolvedTarget.provider || '',
            model: resolvedTarget.model || '',
            status: 'error',
            latencyMs: Date.now() - startedMs,
            errorMessage: err?.message || 'AI 解卦失败'
          });
        };

        const startedMs = Date.now();
        if (body.stream === true) {
          res.writeHead(200, {
            ...baseHeaders,
            ...rateLimitHeaders,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no'
          });
          const abortController = new AbortController();
          const streamEntry = { res, abortController };
          activeStreams.add(streamEntry);
          const handleClientAbort = () => {
            if (!res.writableEnded) {
              abortController.abort();
            }
          };
          req.on('aborted', handleClientAbort);
          res.on('close', handleClientAbort);

          const activeStrategy = scopedDb.getActiveStrategy();
          const aiStatus = buildAiStatus(scopedDb);
          sendSseEvent(res, 'meta', {
            chartId: body.chartId || body.chart?.chartId || null,
            strategy: activeStrategy
              ? { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name }
              : null,
            aiStatus,
            isManaged: isManagedCall,
            provider: resolvedTarget?.provider || 'local-rule',
            model: resolvedTarget?.model || 'classical-rule-engine',
            contextWindow: resolvedTarget?.contextWindow ?? 1048576,
            reasoningEffort: resolvedTarget?.reasoningEffort ?? 'off'
          });
          try {
            const result = await interpretReading(scopedDb, {
              chartId: body.chartId,
              chart: body.chart,
              followUpQuestion: body.followUpQuestion || '',
              aiConfigOverride,
              allowLocalFallback: Boolean(body.allowLocalFallback),
              stream: true,
              signal: abortController.signal,
              onDelta: (text) => sendSseEvent(res, 'delta', { text })
            });
            logInterpretSuccess(result);
            if (!abortController.signal.aborted) {
              sendSseEvent(res, 'done', formatInterpretResult(result));
            }
          } catch (err) {
            if (!abortController.signal.aborted && err?.name !== 'AbortError') {
              logInterpretError(startedMs, err);
              sendSseEvent(res, 'error', { error: sanitizeSecretText(err.message || 'AI 流式解卦失败') });
            }
          } finally {
            releaseManagedSlot();
            activeStreams.delete(streamEntry);
            req.off('aborted', handleClientAbort);
            res.off('close', handleClientAbort);
            if (!res.writableEnded) res.end();
          }
          return;
        }

        let result;
        try {
          result = await interpretReading(scopedDb, {
            chartId: body.chartId,
            chart: body.chart,
            followUpQuestion: body.followUpQuestion || '',
            aiConfigOverride,
            allowLocalFallback: Boolean(body.allowLocalFallback),
            stream: false
          });
          logInterpretSuccess(result);
        } catch (err) {
          logInterpretError(startedMs, err);
          err.message = sanitizeSecretText(err.message || 'AI 解卦失败');
          throw err;
        } finally {
          releaseManagedSlot();
        }
        replyJson(200, formatInterpretResult(result));
        return;
      }

      // 8. 策略版本管控与基于本地验卦反馈的 AI 自优化 API
      if (method === 'GET' && pathname === '/api/strategy/current') {
        replyJson(200, {
          strategy: scopedDb.getActiveStrategy(),
          immutableLaws: IMMUTABLE_LAWS,
          bounds: STRATEGY_BOUNDS,
          defaultConfig: DEFAULT_STRATEGY_CONFIG
        });
        return;
      }
      if (method === 'PUT' && pathname === '/api/strategy/current') {
        const body = await parseJsonBody();
        const current = scopedDb.getActiveStrategy();
        const patchObj = body.patch || body.config || body;
        const validated = validateAndClampStrategyPatch(current.config, patchObj);
        const diff = computeStrategyDiff(current.config, validated.config);
        if (diff.length === 0) {
          replyJson(200, {
            strategy: current,
            diff,
            warnings: validated.warnings,
            clampedFields: validated.clampedFields,
            unchanged: true
          });
          return;
        }
        const created = scopedDb.createStrategyVersion({
          name: body.name || `手工微调策略 v${Math.max(...scopedDb.listStrategies().map((s) => s.version), 0) + 1}`,
          config: validated.config,
          changeSummary: body.changeSummary || `手工调整 ${diff.length} 项策略参数`,
          rationale: body.rationale || '用户基于本地使用与验卦体验手工微调策略配置',
          evidenceChartIds: Array.isArray(body.evidenceChartIds) ? body.evidenceChartIds : [],
          createdBy: 'user',
          parentVersionId: current.id,
          activate: true
        });
        let proposalRun = null;
        if (body.recordProposal === true) {
          proposalRun = scopedDb.createOptimizationRun({
            triggerType: 'manual_tune',
            analyzerMode: 'manual',
            scopeType: 'self',
            sampleCount: 0,
            metrics: {
              changeSummary: created.changeSummary,
              customName: created.name,
              warnings: validated.warnings,
              clampedFields: validated.clampedFields,
              baseStrategyVersion: current.version
            },
            diagnosisMarkdown: `## 个人手动策略微调（v${current.version} → v${created.version}）\n\n- **变更项数**：${diff.length} 项\n- **调整说明**：${created.rationale}`,
            proposedConfig: validated.config,
            diff,
            rationale: created.rationale,
            evidenceChartIds: created.evidenceChartIds,
            appliedStrategyId: created.id,
            status: 'applied',
            resolvedAt: new Date().toISOString()
          });
        }
        if (authUser) {
          writeAudit({
            action: 'strategy.manual_tune',
            targetType: 'strategy',
            targetId: String(created.id),
            detail: { version: created.version, diffCount: diff.length, proposalId: proposalRun?.id ?? null }
          });
        }
        replyJson(200, {
          strategy: created,
          run: proposalRun,
          diff,
          warnings: validated.warnings,
          clampedFields: validated.clampedFields,
          unchanged: false,
          versions: scopedDb.listStrategies()
        });
        return;
      }
      if (method === 'GET' && pathname === '/api/strategy/versions') {
        const versions = scopedDb.listStrategies();
        replyJson(200, { items: versions, versions, activeStrategy: scopedDb.getActiveStrategy() });
        return;
      }
      const stratActivateMatch = pathname.match(/^\/api\/strategy\/versions\/(\d+)\/activate$/);
      if (method === 'POST' && stratActivateMatch) {
        const strategy = scopedDb.activateStrategyVersion(Number(stratActivateMatch[1]));
        const versions = scopedDb.listStrategies();
        replyJson(200, { strategy, versions });
        return;
      }
      if (method === 'GET' && pathname === '/api/strategy/optimizations') {
        const result = scopedDb.queryOptimizationRuns({
          search: url.searchParams.get('search') || '',
          status: url.searchParams.get('status') || '',
          analyzerMode: url.searchParams.get('analyzerMode') || '',
          limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
          offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
        });
        replyJson(200, { items: result.items, runs: result.items, total: result.total, statusCounts: result.statusCounts });
        return;
      }
      if (method === 'POST' && pathname === '/api/strategy/manual') {
        const body = await parseJsonBody();
        const result = createManualStrategyProposal(scopedDb, {
          patch: body.patch,
          config: body.config,
          name: body.name || '',
          changeSummary: body.changeSummary || '',
          rationale: body.rationale || '',
          apply: Boolean(body.apply)
        });
        if (authUser && result.ok) {
          writeAudit({
            action: 'strategy.manual_tune',
            targetType: 'optimization_run',
            targetId: result.run ? String(result.run.id) : null,
            detail: { apply: Boolean(body.apply), diffCount: result.diff.length }
          });
        }
        replyJson(200, { ...result, versions: scopedDb.listStrategies() });
        return;
      }
      if (method === 'POST' && pathname === '/api/strategy/optimize') {
        const body = await parseJsonBody();
        if (scopedDb.isForceManaged() && body.aiConfig && typeof body.aiConfig === 'object') {
          replyJson(403, { error: '管理员当前已启用统一托管模式，暂不允许传入自定义 AI 配置', code: 'CUSTOM_AI_DISABLED' });
          return;
        }
        if (body.preferAi !== false) {
          const optTarget = resolveActiveAiConfig(scopedDb, body.aiConfigId ?? body.aiConfig);
          if (optTarget && !optTarget.isManaged && !optTarget.isGlobal && optTarget.provider !== 'local-rule' && optTarget.baseUrl) {
            await assertAllowedAiUrl(optTarget.baseUrl, { requireDnsResolution: true });
          }
        }
        const result = await runStrategyOptimization(scopedDb, {
          triggerType: body.triggerType || 'manual',
          apply: Boolean(body.apply),
          preferAi: body.preferAi !== false,
          focusNote: body.focusNote || '',
          aiConfigOverride: body.aiConfigId ?? body.aiConfig
        });
        replyJson(200, result);
        return;
      }
      const optApplyMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/apply$/);
      if (method === 'POST' && optApplyMatch) {
        const result = applyOptimizationProposal(scopedDb, Number(optApplyMatch[1]));
        replyJson(200, { ...result, versions: scopedDb.listStrategies() });
        return;
      }
      const optRollbackMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/rollback$/);
      if (method === 'POST' && optRollbackMatch) {
        const runId = Number(optRollbackMatch[1]);
        const result = rollbackOptimizationProposal(scopedDb, runId);
        if (authUser && result.changed) {
          writeAudit({
            action: 'strategy.proposal_rollback',
            targetType: 'optimization_run',
            targetId: String(runId),
            detail: { restoredVersion: result.activeStrategy?.version ?? null }
          });
        }
        replyJson(200, { ok: true, ...result });
        return;
      }
      const optRejectMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/reject$/);
      if (method === 'POST' && optRejectMatch) {
        replyJson(200, rejectOptimizationProposal(scopedDb, Number(optRejectMatch[1])));
        return;
      }

      // 8.5 管理员后台 RBAC 鉴权、用户/数据管理与选定用户样本定向策略更新 API
      if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
        if (!authUser) {
          const bodyObj = method !== 'GET' && method !== 'HEAD' ? await parseJsonBody() : undefined;
          if (await proxyRemoteSyncedRequest({ bodyObj })) return;
          replyJson(401, { error: '请先使用管理员账号登录' });
          return;
        }
        if (authUser.role !== 'admin' || authUser.status !== 'active') {
          replyJson(403, { error: '无权访问管理后台，仅限活跃管理员操作' });
          return;
        }

        if (method === 'GET' && pathname === '/api/admin/overview') {
          replyJson(200, db.getAdminOverview());
          return;
        }
        if (method === 'GET' && pathname === '/api/admin/settings') {
          const settings = db.getAuthPolicy();
          replyJson(200, { ok: true, settings, policy: settings });
          return;
        }
        if (method === 'PUT' && pathname === '/api/admin/settings') {
          const body = await parseJsonBody();
          const patch = body.settings || body.policy || body;
          const settings = db.updateAuthPolicy(patch, authUser.id);
          writeAudit({
            action: 'admin.settings_update',
            targetType: 'settings',
            targetId: 'auth_policy',
            detail: settings
          });
          replyJson(200, { ok: true, settings, policy: settings });
          return;
        }

        if (pathname === '/api/admin/ai/policy') {
          if (method === 'GET') {
            replyJson(200, { ok: true, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
            return;
          }
          if (method === 'PUT') {
            const body = await parseJsonBody();
            const policy = db.updateAiPolicy(body.policy || body, authUser.id);
            writeAudit({
              action: 'admin.ai_policy_update',
              targetType: 'settings',
              targetId: 'ai_policy',
              detail: policy
            });
            replyJson(200, { ok: true, policy, stats: db.getManagedAiStats() });
            return;
          }
          replyJson(404, { error: 'Not Found', path: pathname });
          return;
        }
        if (method === 'POST' && (pathname === '/api/admin/ai/test' || pathname === '/api/admin/ai/models')) {
          const body = await parseJsonBody();
          const refId = body?.id ?? body?.configId;
          const stored = refId ? db.getGlobalAiConfigById(refId, { includeSecret: true }) : null;
          const incomingKey = String(body?.apiKey || '').trim();
          const useStoredKey = (!incomingKey || incomingKey.includes('****') || /^\*+$/.test(incomingKey)) && stored;
          const draftConfig = stored || body?.provider || body?.baseUrl
            ? {
              ...(stored || {}),
              ...(body || {}),
              id: stored?.id ?? null,
              provider: body?.provider || stored?.provider || 'custom',
              baseUrl: body?.baseUrl !== undefined && String(body.baseUrl).trim() !== '' ? String(body.baseUrl).trim() : (stored?.baseUrl || ''),
              model: body?.model !== undefined && String(body.model).trim() !== '' ? String(body.model).trim() : (stored?.model || ''),
              apiKey: useStoredKey ? stored.apiKey : incomingKey
            }
            : null;
          const result = pathname === '/api/admin/ai/test'
            ? await testAiConnection(draftConfig)
            : await fetchProviderModels(draftConfig);
          replyJson(200, result);
          return;
        }
        if (pathname === '/api/admin/ai/configs' || pathname.startsWith('/api/admin/ai/configs/')) {
          const adminAiMatch = pathname.match(/^\/api\/admin\/ai\/configs\/(\d+)(?:\/(activate|test))?$/);
          if (method === 'GET' && pathname === '/api/admin/ai/configs') {
            const items = db.listGlobalAiConfigs();
            replyJson(200, { ok: true, items, configs: items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
            return;
          }
          if (method === 'POST' && pathname === '/api/admin/ai/configs') {
            const body = await parseJsonBody();
            delete body.ownerId;
            const config = db.upsertGlobalAiConfig(body);
            writeAudit({
              action: 'admin.ai_config_upsert',
              targetType: 'ai_config',
              targetId: String(config.id),
              detail: {
                scope: 'global',
                name: config.name,
                provider: config.provider,
                model: config.model,
                enabled: config.enabled,
                distributionScope: config.distributionScope,
                targetUserCount: config.targetUserIds.length
              }
            });
            const items = db.listGlobalAiConfigs();
            replyJson(200, { ok: true, config, items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
            return;
          }
          if (adminAiMatch && method === 'PUT' && !adminAiMatch[2]) {
            const body = await parseJsonBody();
            delete body.ownerId;
            const config = db.upsertGlobalAiConfig({ ...body, id: Number(adminAiMatch[1]) });
            writeAudit({
              action: 'admin.ai_config_update',
              targetType: 'ai_config',
              targetId: String(config.id),
              detail: {
                scope: 'global',
                name: config.name,
                provider: config.provider,
                model: config.model,
                enabled: config.enabled,
                distributionScope: config.distributionScope,
                targetUserCount: config.targetUserIds.length
              }
            });
            const items = db.listGlobalAiConfigs();
            replyJson(200, { ok: true, config, items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
            return;
          }
          if (adminAiMatch && method === 'POST' && adminAiMatch[2] === 'activate') {
            const config = db.activateGlobalAiConfig(Number(adminAiMatch[1]));
            writeAudit({
              action: 'admin.ai_config_activate',
              targetType: 'ai_config',
              targetId: String(config.id),
              detail: { scope: 'global', name: config.name }
            });
            const items = db.listGlobalAiConfigs();
            replyJson(200, { ok: true, config, items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
            return;
          }
          if (adminAiMatch && method === 'POST' && adminAiMatch[2] === 'test') {
            const targetId = Number(adminAiMatch[1]);
            const stored = db.getGlobalAiConfigById(targetId, { includeSecret: true });
            if (!stored) {
              replyJson(404, { error: `未找到 AI 配置 ID: ${targetId}` });
              return;
            }
            const result = await testAiConnection(stored);
            const config = db.recordAiConfigTestResult(targetId, result);
            writeAudit({
              action: 'admin.ai_config_test',
              targetType: 'ai_config',
              targetId: String(targetId),
              status: result.ok ? 'ok' : 'failed',
              detail: {
                scope: 'global',
                name: stored.name,
                provider: result.provider,
                model: result.model,
                ok: result.ok,
                latencyMs: result.latencyMs,
                error: result.error ? sanitizeSecretText(result.error).slice(0, 300) : ''
              }
            });
            const items = db.listGlobalAiConfigs();
            replyJson(200, { ok: result.ok, result, config, items, stats: db.getManagedAiStats() });
            return;
          }
          if (adminAiMatch && method === 'DELETE' && !adminAiMatch[2]) {
            const result = db.deleteGlobalAiConfig(Number(adminAiMatch[1]));
            writeAudit({
              action: 'admin.ai_config_delete',
              targetType: 'ai_config',
              targetId: String(adminAiMatch[1]),
              detail: { scope: 'global', deleted: result.deleted }
            });
            const items = db.listGlobalAiConfigs();
            replyJson(200, { ok: true, ...result, items, policy: db.getAiPolicy(), stats: db.getManagedAiStats() });
            return;
          }
          replyJson(404, { error: 'Not Found', path: pathname });
          return;
        }
        if (pathname === '/api/admin/announcements' || pathname.startsWith('/api/admin/announcements/')) {
          const adminAnnMatch = pathname.match(/^\/api\/admin\/announcements\/([^/]+)$/);
          if (method === 'GET' && pathname === '/api/admin/announcements') {
            const result = db.listAnnouncementsAdmin({
              status: url.searchParams.get('status') || 'all',
              search: url.searchParams.get('search') || ''
            });
            replyJson(200, { ok: true, ...result });
            return;
          }
          if (method === 'POST' && pathname === '/api/admin/announcements') {
            const body = await parseJsonBody();
            const announcement = db.createAnnouncementAdmin(body, {
              actorId: authUser.id,
              actorName: authUser.displayName || authUser.username
            });
            writeAudit({
              action: 'admin.announcement_create',
              targetType: 'announcement',
              targetId: announcement.id,
              detail: {
                title: announcement.title,
                level: announcement.level,
                audience: announcement.audience,
                pinned: announcement.pinned,
                enabled: announcement.enabled
              }
            });
            const listed = db.listAnnouncementsAdmin();
            replyJson(200, { ok: true, announcement, items: listed.items, activeCount: listed.activeCount });
            return;
          }
          if (adminAnnMatch && method === 'PUT') {
            const annId = adminAnnMatch[1];
            const body = await parseJsonBody();
            const announcement = db.updateAnnouncementAdmin(annId, body);
            writeAudit({
              action: 'admin.announcement_update',
              targetType: 'announcement',
              targetId: annId,
              detail: {
                title: announcement.title,
                level: announcement.level,
                audience: announcement.audience,
                pinned: announcement.pinned,
                enabled: announcement.enabled
              }
            });
            const listed = db.listAnnouncementsAdmin();
            replyJson(200, { ok: true, announcement, items: listed.items, activeCount: listed.activeCount });
            return;
          }
          if (adminAnnMatch && method === 'DELETE') {
            const annId = adminAnnMatch[1];
            const result = db.deleteAnnouncementAdmin(annId);
            writeAudit({
              action: 'admin.announcement_delete',
              targetType: 'announcement',
              targetId: annId,
              detail: { title: result.title }
            });
            const listed = db.listAnnouncementsAdmin();
            replyJson(200, { ok: true, deleted: true, id: annId, items: listed.items, activeCount: listed.activeCount });
            return;
          }
          replyJson(404, { error: 'Not Found', path: pathname });
          return;
        }
        if (method === 'GET' && pathname === '/api/admin/reviews') {
          const result = db.listReviewsAdmin({
            status: url.searchParams.get('status') || 'pending',
            search: url.searchParams.get('search') || ''
          });
          replyJson(200, { ok: true, ...result });
          return;
        }
        if (method === 'GET' && pathname === '/api/admin/users') {
          const queryRes = db.queryUsersAdmin({
            search: url.searchParams.get('search') || undefined,
            role: url.searchParams.get('role') || undefined,
            status: url.searchParams.get('status') || undefined,
            sortBy: url.searchParams.get('sortBy') || undefined,
            limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
            offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
          });
          replyJson(200, {
            items: queryRes.items,
            users: queryRes.items,
            total: queryRes.total,
            statusCounts: queryRes.statusCounts,
            limit: queryRes.limit,
            offset: queryRes.offset
          });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/users') {
          const body = await parseJsonBody();
          const user = db.adminCreateUser(body);
          writeAudit({
            action: 'admin.user_create',
            targetType: 'user',
            targetId: user.id,
            detail: { username: user.username, role: user.role, status: user.status }
          });
          replyJson(200, { ok: true, user });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/users/batch-action') {
          const body = await parseJsonBody();
          const result = db.adminBatchUserAction(body, { operatorId: authUser.id });
          if (body.action === 'enable' || body.action === 'approve') {
            for (const u of result.items) clearAccountLoginFailures(u);
          }
          const auditAction = body.action === 'approve'
            ? 'admin.user_approve'
            : (body.action === 'reject'
              ? 'admin.user_reject'
              : (body.action === 'revoke_sessions' ? 'admin.user_sessions_revoke' : 'admin.user_update'));
          writeAudit({
            action: auditAction,
            targetType: 'users_batch',
            targetId: result.items.map((u) => u.id).slice(0, 20).join(',') || null,
            detail: {
              batchAction: body.action,
              role: body.role,
              reviewNote: body.reviewNote || '',
              affectedCount: result.affectedCount,
              revokedSessions: result.revokedSessions || 0,
              skippedIds: result.skippedIds
            }
          });
          replyJson(200, { ok: true, ...result });
          return;
        }
        const adminUserApproveMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/approve$/);
        if (method === 'POST' && adminUserApproveMatch) {
          const userId = adminUserApproveMatch[1];
          const body = await parseJsonBody();
          const user = db.adminApproveUser(userId, body, { operatorId: authUser.id });
          writeAudit({
            action: 'admin.user_approve',
            targetType: 'user',
            targetId: userId,
            detail: { username: user.username, role: user.role, reviewNote: user.reviewNote }
          });
          replyJson(200, { ok: true, user });
          return;
        }
        const adminUserRejectMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/reject$/);
        if (method === 'POST' && adminUserRejectMatch) {
          const userId = adminUserRejectMatch[1];
          const body = await parseJsonBody();
          const user = db.adminRejectUser(userId, body, { operatorId: authUser.id });
          writeAudit({
            action: 'admin.user_reject',
            targetType: 'user',
            targetId: userId,
            detail: { username: user.username, reviewNote: user.reviewNote }
          });
          replyJson(200, { ok: true, user });
          return;
        }
        const adminUserDataMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/data$/);
        if (adminUserDataMatch) {
          const userId = adminUserDataMatch[1];
          if (method === 'GET') {
            const detail = db.getUserAdminDetail(userId);
            if (!detail) {
              replyJson(404, { error: `未找到用户账号: ${userId}` });
              return;
            }
            replyJson(200, detail);
            return;
          }
          if (method === 'DELETE') {
            const targetUser = db.getUserById(userId);
            if (!targetUser) {
              replyJson(404, { error: `未找到用户账号: ${userId}` });
              return;
            }
            const body = await parseJsonBody();
            const qInc = url.searchParams.get('includeStrategies');
            const includeStrategies = qInc === '1' || qInc === 'true' || body.includeStrategies === true;
            const cleared = db.clearUserData(userId, { includeStrategies });
            writeAudit({
              action: 'admin.user_data_clear',
              targetType: 'user',
              targetId: userId,
              detail: { username: targetUser.username, includeStrategies, cleared }
            });
            replyJson(200, { ok: true, userId, cleared });
            return;
          }
        }
        const adminUserSingleSessionMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/sessions\/([^/]+)$/);
        if (method === 'DELETE' && adminUserSingleSessionMatch) {
          const userId = adminUserSingleSessionMatch[1];
          const sessionId = adminUserSingleSessionMatch[2];
          const targetUser = db.getUserById(userId);
          if (!targetUser) {
            replyJson(404, { error: `未找到用户账号: ${userId}` });
            return;
          }
          const result = db.revokeUserSession(userId, sessionId);
          writeAudit({
            action: 'admin.user_session_revoke',
            targetType: 'user',
            targetId: userId,
            detail: { username: targetUser.username, sessionId, revoked: result.revoked }
          });
          replyJson(200, { ok: true, revoked: result.revoked, userId, sessionId });
          return;
        }
        const adminUserSessionsMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/sessions$/);
        if (method === 'DELETE' && adminUserSessionsMatch) {
          const userId = adminUserSessionsMatch[1];
          const targetUser = db.getUserById(userId);
          if (!targetUser) {
            replyJson(404, { error: `未找到用户账号: ${userId}` });
            return;
          }
          const revokedCount = db.revokeAllUserSessions(userId);
          writeAudit({
            action: 'admin.user_sessions_revoke',
            targetType: 'user',
            targetId: userId,
            detail: { username: targetUser.username, revokedCount }
          });
          replyJson(200, { ok: true, revokedCount, userId });
          return;
        }
        const adminUserExportMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/export$/);
        if (method === 'GET' && adminUserExportMatch) {
          const userId = adminUserExportMatch[1];
          const targetUser = db.getUserById(userId);
          if (!targetUser) {
            replyJson(404, { error: `未找到用户账号: ${userId}` });
            return;
          }
          const bundle = db.exportAccountBundle(userId);
          // 管理员导出不包含用户私有 AI 配置（名称、地址、模型与密钥片段均属私密）
          delete bundle.aiConfigs;
          const safeName = String(targetUser.username || userId).replace(/[^a-zA-Z0-9._-]/g, '_');
          const dateStamp = new Date().toISOString().slice(0, 10);
          writeAudit({
            action: 'admin.user_export',
            targetType: 'user',
            targetId: userId,
            detail: { username: targetUser.username, readings: bundle.readings.length }
          });
          replyJson(200, bundle, {
            'Content-Disposition': `attachment; filename="yijing-user-${safeName}-${dateStamp}.json"`
          });
          return;
        }
        const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
        if (adminUserMatch) {
          const userId = adminUserMatch[1];
          if (method === 'PUT') {
            const body = await parseJsonBody();
            const user = db.adminUpdateUser(userId, body, { operatorId: authUser.id });
            if (body.resetPassword || body.status === 'active' || body.unlockLogin === true) {
              clearAccountLoginFailures(user);
            }
            writeAudit({
              action: 'admin.user_update',
              targetType: 'user',
              targetId: userId,
              detail: {
                username: user.username,
                role: body.role,
                status: body.status,
                passwordReset: Boolean(body.resetPassword),
                unlockedLogin: Boolean(body.unlockLogin)
              }
            });
            replyJson(200, { ok: true, user });
            return;
          }
          if (method === 'DELETE') {
            const targetBefore = db.getUserById(userId);
            const result = db.adminDeleteUser(userId, { operatorId: authUser.id });
            if (targetBefore) clearAccountLoginFailures(targetBefore);
            writeAudit({
              action: 'admin.user_delete',
              targetType: 'user',
              targetId: userId,
              detail: { username: result.username }
            });
            replyJson(200, { ok: true, ...result });
            return;
          }
        }
        if (method === 'GET' && pathname === '/api/admin/invites') {
          const result = db.listInvitationsAdmin({
            status: url.searchParams.get('status') || undefined,
            search: url.searchParams.get('search') || undefined,
            createdBy: url.searchParams.get('createdBy') || undefined
          });
          replyJson(200, { ok: true, ...result });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/invites') {
          const body = await parseJsonBody();
          const items = db.createInvitations({
            createdBy: authUser.id,
            createdByRole: 'admin',
            count: body.count ?? 1,
            prefix: body.prefix || 'YJ',
            role: body.role || 'user',
            autoApprove: body.autoApprove !== false,
            maxUses: body.maxUses ?? 1,
            expiresInDays: body.expiresInDays,
            boundEmail: body.boundEmail,
            note: body.note || ''
          });
          writeAudit({
            action: 'invite.create',
            targetType: 'invitation',
            targetId: items[0]?.id || null,
            detail: {
              count: items.length,
              codes: items.map((i) => i.code),
              role: items[0]?.role,
              autoApprove: items[0]?.autoApprove,
              maxUses: items[0]?.maxUses
            }
          });
          replyJson(200, { ok: true, items, invite: items[0] });
          return;
        }
        const adminInviteMatch = pathname.match(/^\/api\/admin\/invites\/([^/]+)$/);
        if (adminInviteMatch) {
          const inviteId = adminInviteMatch[1];
          if (method === 'PUT') {
            const before = db.getInvitationById(inviteId);
            if (!before) {
              replyJson(404, { error: `未找到邀请码 ID: ${inviteId}` });
              return;
            }
            const body = await parseJsonBody();
            const invite = db.updateInvitationAdmin(inviteId, body);
            const actionName = body.status === 'revoked' && before.status !== 'revoked' ? 'invite.revoke' : 'invite.update';
            writeAudit({
              action: actionName,
              targetType: 'invitation',
              targetId: inviteId,
              detail: { code: invite.code, status: invite.status, maxUses: invite.maxUses, role: invite.role }
            });
            replyJson(200, { ok: true, invite });
            return;
          }
          if (method === 'DELETE') {
            const result = db.deleteInvitationAdmin(inviteId);
            writeAudit({
              action: 'invite.delete',
              targetType: 'invitation',
              targetId: inviteId,
              detail: { code: result.code }
            });
            replyJson(200, { ok: true, deleted: true, id: inviteId });
            return;
          }
        }
        if (method === 'GET' && pathname === '/api/admin/access-codes') {
          const result = db.listAccessCodesAdmin({
            status: url.searchParams.get('status') || undefined,
            search: url.searchParams.get('search') || undefined,
            limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 100,
            offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
          });
          replyJson(200, { ok: true, ...result });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/access-codes') {
          const body = await parseJsonBody();
          const items = db.createAccessCodes({
            createdBy: authUser.id,
            count: body.count ?? 1,
            prefix: body.prefix || 'AK',
            maxUses: body.maxUses ?? 1,
            expiresInDays: body.expiresInDays,
            sessionHours: body.sessionHours,
            note: body.note || ''
          });
          writeAudit({
            action: 'access_code.create',
            targetType: 'access_code',
            targetId: items[0]?.id || null,
            detail: {
              count: items.length,
              codes: items.map((i) => i.code),
              maxUses: items[0]?.maxUses,
              sessionHours: items[0]?.sessionHours
            }
          });
          replyJson(200, { ok: true, items, accessCode: items[0] });
          return;
        }
        const adminAccessCodeMatch = pathname.match(/^\/api\/admin\/access-codes\/([^/]+)$/);
        if (adminAccessCodeMatch) {
          const accessCodeId = adminAccessCodeMatch[1];
          if (method === 'PUT' || method === 'PATCH') {
            const before = db.getAccessCodeById(accessCodeId);
            if (!before) {
              replyJson(404, { error: `未找到访问码 ID: ${accessCodeId}` });
              return;
            }
            const body = await parseJsonBody();
            const accessCode = db.updateAccessCodeAdmin(accessCodeId, body);
            const actionName = body.status === 'revoked' && before.status !== 'revoked' ? 'access_code.revoke' : 'access_code.update';
            writeAudit({
              action: actionName,
              targetType: 'access_code',
              targetId: accessCodeId,
              detail: {
                code: accessCode.code,
                status: accessCode.status,
                maxUses: accessCode.maxUses,
                usedCount: accessCode.usedCount,
                sessionHours: accessCode.sessionHours
              }
            });
            replyJson(200, { ok: true, accessCode });
            return;
          }
          if (method === 'DELETE') {
            const result = db.deleteAccessCodeAdmin(accessCodeId);
            writeAudit({
              action: 'access_code.delete',
              targetType: 'access_code',
              targetId: accessCodeId,
              detail: { code: result.code }
            });
            replyJson(200, { ok: true, deleted: true, id: accessCodeId });
            return;
          }
        }
        if (method === 'GET' && pathname === '/api/admin/readings') {
          const onlyVerifiedParam = url.searchParams.get('onlyVerified');
          const result = db.listReadingsAdmin({
            userIds: url.searchParams.get('userIds') || undefined,
            chartIds: url.searchParams.get('chartIds') || undefined,
            mode: url.searchParams.get('mode') || undefined,
            category: url.searchParams.get('category') || undefined,
            outcome: url.searchParams.get('outcome') || undefined,
            onlyVerified: onlyVerifiedParam === 'true' || onlyVerifiedParam === '1',
            search: url.searchParams.get('search') || undefined,
            limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
            offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
          });
          replyJson(200, result);
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/readings/batch-delete') {
          const body = await parseJsonBody();
          const result = db.adminBatchDeleteReadings(body);
          writeAudit({
            action: 'admin.reading_batch_delete',
            targetType: 'reading',
            targetId: result.deletedChartIds.slice(0, 20).join(',') || null,
            detail: { deletedCount: result.deletedCount }
          });
          replyJson(200, { ok: true, ...result });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/readings/export') {
          const body = await parseJsonBody();
          const result = db.exportReadingsAdmin({
            userIds: body.userIds,
            chartIds: body.chartIds
          });
          const dateStamp = new Date().toISOString().slice(0, 10);
          writeAudit({
            action: 'admin.readings_export',
            targetType: 'reading',
            targetId: 'batch-export',
            detail: { total: result.total }
          });
          replyJson(200, result, {
            'Content-Disposition': `attachment; filename="yijing-readings-export-${dateStamp}.json"`
          });
          return;
        }
        const adminVerifyMatch = pathname.match(/^\/api\/admin\/readings\/([^/]+)\/verify$/);
        if (method === 'PUT' && adminVerifyMatch) {
          const chartId = adminVerifyMatch[1];
          const body = await parseJsonBody();
          const timingMatch = body.timingMatch === 'on_time' ? 'exact' : body.timingMatch;
          const verification = db.adminUpsertVerification(chartId, body.ownerId || null, {
            ...body,
            timingMatch
          });
          replyJson(200, { ok: true, verification });
          return;
        }
        const adminReadingMatch = pathname.match(/^\/api\/admin\/readings\/([^/]+)$/);
        if (adminReadingMatch) {
          const chartId = adminReadingMatch[1];
          const targetOwnerId = url.searchParams.get('ownerId') || null;
          if (method === 'GET') {
            const detail = db.getReadingAdmin(chartId, targetOwnerId);
            if (!detail) {
              replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
              return;
            }
            replyJson(200, detail);
            return;
          }
          if (method === 'DELETE') {
            const result = db.adminDeleteReading(chartId, targetOwnerId);
            if (!result.deleted) {
              replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
              return;
            }
            writeAudit({
              action: 'admin.reading_delete',
              targetType: 'reading',
              targetId: chartId,
              detail: { ownerId: targetOwnerId }
            });
            replyJson(200, { ok: true, ...result });
            return;
          }
        }
        if (method === 'GET' && pathname === '/api/admin/strategy/optimizations') {
          const result = db.queryAdminOptimizationRuns({
            search: url.searchParams.get('search') || '',
            status: url.searchParams.get('status') || '',
            targetScope: url.searchParams.get('targetScope') || '',
            analyzerMode: url.searchParams.get('analyzerMode') || '',
            limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
            offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
          });
          replyJson(200, {
            items: result.items,
            runs: result.items,
            total: result.total,
            statusCounts: result.statusCounts,
            globalStrategy: db.getGlobalDefaultStrategy()
          });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/strategy/manual') {
          const body = await parseJsonBody();
          const result = runAdminManualStrategyDecision(db, {
            adminUserId: authUser.id,
            userIds: body.userIds,
            targetScope: body.targetScope || 'global_default',
            patch: body.patch,
            config: body.config,
            name: body.name || '',
            changeSummary: body.changeSummary || '',
            rationale: body.rationale || '',
            apply: Boolean(body.apply)
          });
          if (result.ok) {
            writeAudit({
              action: 'admin.strategy_manual',
              targetType: 'optimization_run',
              targetId: result.run ? String(result.run.id) : null,
              detail: {
                targetScope: body.targetScope || 'global_default',
                apply: Boolean(body.apply),
                diffCount: result.diff.length
              }
            });
            if (body.apply && result.appliedResult) {
              writeAudit({
                action: 'admin.strategy_apply',
                targetType: 'optimization_run',
                targetId: result.run ? String(result.run.id) : null,
                detail: {
                  targetScope: result.appliedResult.targetScope,
                  affectedUserCount: result.appliedResult.affectedUserCount,
                  source: 'manual'
                }
              });
            }
          }
          replyJson(200, { ...result, globalStrategy: db.getGlobalDefaultStrategy() });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/strategy/optimize') {
          const body = await parseJsonBody();
          const result = await runAdminTargetedOptimization(db, {
            adminUserId: authUser.id,
            userIds: body.userIds,
            chartIds: body.chartIds,
            targetScope: body.targetScope || 'global_default',
            apply: Boolean(body.apply),
            preferAi: body.preferAi !== false,
            focusNote: body.focusNote || '',
            aiConfigOverride: body.aiConfigId ?? body.aiConfig
          });
          writeAudit({
            action: 'admin.strategy_optimize',
            targetType: 'optimization_run',
            targetId: result.run ? String(result.run.id) : null,
            detail: {
              targetScope: body.targetScope || 'global_default',
              apply: Boolean(body.apply),
              sampleCount: result.run?.sampleCount || 0,
              ok: Boolean(result.ok)
            }
          });
          if (body.apply && result.ok && result.appliedResult) {
            writeAudit({
              action: 'admin.strategy_apply',
              targetType: 'optimization_run',
              targetId: result.run ? String(result.run.id) : null,
              detail: {
                targetScope: result.appliedResult.targetScope,
                affectedUserCount: result.appliedResult.affectedUserCount
              }
            });
          }
          replyJson(200, result);
          return;
        }
        const adminOptApplyMatch = pathname.match(/^\/api\/admin\/strategy\/optimizations\/(\d+)\/apply$/);
        if (method === 'POST' && adminOptApplyMatch) {
          const body = await parseJsonBody();
          const runId = Number(adminOptApplyMatch[1]);
          const result = applyAdminOptimizationProposal(db, runId, {
            targetScope: body.targetScope,
            userIds: body.userIds
          });
          writeAudit({
            action: 'admin.strategy_apply',
            targetType: 'optimization_run',
            targetId: String(runId),
            detail: {
              targetScope: result.appliedResult?.targetScope || body.targetScope || null,
              affectedUserCount: result.appliedResult?.affectedUserCount ?? 0
            }
          });
          replyJson(200, { ok: true, ...result, globalStrategy: db.getGlobalDefaultStrategy() });
          return;
        }
        const rollbackMatch = pathname.match(/^\/api\/admin\/strategy\/optimizations\/(\d+)\/rollback$/);
        if (method === 'POST' && rollbackMatch) {
          const runId = Number(rollbackMatch[1]);
          const result = db.runInTransaction(() => {
            const restored = db.rollbackAdminOptimization(runId);
            if (restored.changed) writeAudit({
              action: 'admin.strategy_rollback', targetType: 'optimization_run', targetId: String(runId),
              detail: { targetScope: restored.run.targetScope, affectedUserCount: restored.run.metrics.appliedResult.affectedUserCount }
            });
            return restored;
          });
          replyJson(200, { ok: true, ...result });
          return;
        }
        const adminOptRejectMatch = pathname.match(/^\/api\/admin\/strategy\/optimizations\/(\d+)\/reject$/);
        if (method === 'POST' && adminOptRejectMatch) {
          const result = rejectAdminOptimizationProposal(db, Number(adminOptRejectMatch[1]));
          replyJson(200, { ok: true, ...result });
          return;
        }
        if (method === 'GET' && pathname === '/api/admin/audit-logs') {
          const result = db.listAuditLogs({
            action: url.searchParams.get('action') || undefined,
            actor: url.searchParams.get('actor') || undefined,
            status: url.searchParams.get('status') || undefined,
            search: url.searchParams.get('search') || undefined,
            since: url.searchParams.get('since') || undefined,
            until: url.searchParams.get('until') || undefined,
            limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 80,
            offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
          });
          replyJson(200, result);
          return;
        }
        if (method === 'GET' && pathname === '/api/admin/backup') {
          writeAudit({
            action: 'admin.backup_export',
            targetType: 'backup',
            targetId: 'full-site'
          });
          const backup = db.exportAdminBackup();
          const dateStamp = new Date().toISOString().slice(0, 10);
          replyJson(200, backup, {
            'Content-Disposition': `attachment; filename="yijing-admin-backup-${dateStamp}.json"`
          });
          return;
        }

        replyJson(404, { error: 'Not Found', path: pathname });
        return;
      }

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
