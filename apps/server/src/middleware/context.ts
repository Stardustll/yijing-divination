/**
 * Shared Hono application environment types, route context helpers, and security/CORS/auth middleware.
 */
import { randomUUID } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, MiddlewareHandler } from 'hono';
import type { HttpTransport } from '@yijing/ai';
import type { AccessCodeSessionRecord, SystemRuntimeMode, UserRecord } from '@yijing/contracts';
import type { ServerDatabase } from '../db/index.js';
import { extractAccessPassToken, extractAuthToken } from '../security/auth-crypto.js';
import type { AccountLockGuard, RateLimiter } from '../security/rate-limiter.js';
import { HttpStatusError, validateAiUpstreamUrl } from '../security/ssrf.js';

export interface AppRuntimeDeps {
  db: ServerDatabase;
  runtimeMode: SystemRuntimeMode;
  startedAtMs: number;
  version: string;
  trustProxy: boolean;
  corsOrigins: string[];
  authLimiter: RateLimiter | null;
  apiLimiter: RateLimiter | null;
  loginLock: AccountLockGuard;
  inFlightManagedCalls: Map<string, number>;
  aiTransport?: HttpTransport;
  privateAllowedAiTransport: HttpTransport;
  publicOnlyAiTransport: HttpTransport;
}

export interface RequestVariables {
  requestId: string;
  clientIp: string;
  userAgent: string;
  isSecure: boolean;
  authToken: string | null;
  authUser: UserRecord | null;
  rawAccessPassToken: string | null;
  accessPass: AccessCodeSessionRecord | null;
  hasSiteAccess: boolean;
  ownerId: string;
}

export type AppEnv = {
  Variables: RequestVariables;
};

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const BUILTIN_TRUSTED_ORIGINS = new Set([
  'https://appassets.androidplatform.net',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'capacitor://localhost'
]);

/**
 * Normalize a client IP extracted from proxy headers: strip brackets, ports, zone ids,
 * IPv4-mapped prefixes, and bound the length used in rate-limit / lockout keys.
 */
function normalizeClientIp(raw: string): string {
  let ip = String(raw || '').trim();
  const bracketed = ip.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) ip = bracketed[1]!;
  if (ip.startsWith('"') && ip.endsWith('"')) ip = ip.slice(1, -1).trim();
  ip = ip.replace(/^::ffff:/i, '').split('%')[0]!;
  const v4WithPort = ip.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (v4WithPort) ip = v4WithPort[1]!;
  ip = ip.slice(0, 64);
  return ip || '127.0.0.1';
}

/**
 * Determine whether a normalized client IP belongs to a loopback address.
 *
 * @param ip Normalized client IP.
 * @returns True for IPv4 127.0.0.0/8 and IPv6 ::1 loopback addresses.
 */
function isLoopbackClientIp(ip: string): boolean {
  return ip === '::1' || ip === 'localhost' || ip.startsWith('127.');
}

/**
 * Read the direct socket peer IP for Node.js requests, returning empty string when no socket exists (app.request tests).
 *
 * @param c Hono request context.
 * @returns Socket remote address or empty string.
 */
function resolveSocketIp(c: Context<AppEnv>): string {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string | null } } } | undefined;
  if (!env?.incoming?.socket) return '';
  return String(getConnInfo(c).remote.address || '');
}

/**
 * Determine whether an Origin header is the same host as the request `Host` header,
 * tolerating case differences and default-port omission while preserving
 * `https://localhost` + `Host: localhost` mobile/desktop same-origin behavior.
 */
function isSameHostOrigin(origin: string, reqHost: string, isSecure = false): boolean {
  const trimmedOrigin = origin.trim();
  const trimmedHost = reqHost.trim().toLowerCase();
  if (!trimmedOrigin || !trimmedHost) return false;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(trimmedOrigin);
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') return false;
  if (parsedOrigin.username || parsedOrigin.password) return false;
  const originHostname = parsedOrigin.hostname.toLowerCase();
  const isLoopbackHost = originHostname === 'localhost' || originHostname === '127.0.0.1' || originHostname === '[::1]';
  if (isSecure && parsedOrigin.protocol !== 'https:' && !isLoopbackHost) return false;
  const defaultPort = parsedOrigin.protocol === 'https:' ? ':443' : ':80';
  const canonicalOrigin = parsedOrigin.origin.toLowerCase();
  const lowerOrigin = trimmedOrigin.toLowerCase();
  if (lowerOrigin !== canonicalOrigin && lowerOrigin !== `${canonicalOrigin}${defaultPort}`) return false;
  const originHost = parsedOrigin.host.toLowerCase();
  if (originHost === trimmedHost) return true;
  const strippedHost = trimmedHost.endsWith(defaultPort)
    ? trimmedHost.slice(0, -defaultPort.length)
    : trimmedHost;
  return strippedHost === originHost;
}

const PERSONAL_ROUTE_PREFIXES = ['/api/v1/readings', '/api/v1/strategies', '/api/v1/ai'];

const GATE_EXEMPT_PREFIXES = [
  '/openapi.json',
  '/api/v1/system/health',
  '/api/v1/system/ready',
  '/api/v1/system/info',
  '/api/v1/system/announcements',
  '/api/v1/auth/policy',
  '/api/v1/auth/login',
  '/api/v1/auth/register',
  '/api/v1/auth/logout',
  '/api/v1/auth/me',
  '/api/v1/auth/access-code/verify',
  '/api/v1/auth/access-code/logout'
];

/**
 * Helper writing a structured security audit entry tagged with current `requestId`, `clientIp`, and actor.
 *
 * @param c Hono request context.
 * @param db Server database facade.
 * @param entry Audit payload fields.
 */
export function writeRequestAudit(
  c: Context<AppEnv>,
  db: ServerDatabase,
  entry: {
    action: string;
    actorId?: string | null;
    actorUsername?: string | null;
    targetType?: string | null;
    targetId?: string | null;
    status?: 'ok' | 'failed';
    detail?: Record<string, unknown> | null;
  }
): void {
  const authUser = c.get('authUser');
  db.auth.recordAuditLog({
    actorId: entry.actorId !== undefined ? entry.actorId : (authUser?.id ?? null),
    actorUsername: entry.actorUsername !== undefined ? entry.actorUsername : (authUser?.username ?? null),
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    ip: c.get('clientIp'),
    requestId: c.get('requestId'),
    status: entry.status ?? 'ok',
    detail: entry.detail ?? null
  });
}

/**
 * Validate an AI upstream URL respecting `cloud-server` SSRF rules (allowing private URLs for local/desktop or admins).
 *
 * @param c Hono request context.
 * @param deps App runtime dependencies.
 * @param rawUrl Candidate upstream URL.
 * @param requireDnsResolution Whether DNS resolution must succeed.
 */
export async function assertAllowedAiUpstreamUrl(
  c: Context<AppEnv>,
  deps: AppRuntimeDeps,
  rawUrl: string,
  requireDnsResolution = true
): Promise<void> {
  if (!String(rawUrl || '').trim()) return;
  const authUser = c.get('authUser');
  const allowPrivate = deps.runtimeMode !== 'cloud-server'
    || authUser?.role === 'admin'
    || process.env.YIJING_ALLOW_PRIVATE_AI_URLS === '1';
  await validateAiUpstreamUrl(rawUrl, { allowPrivate, requireDnsResolution });
}

/**
 * Validate a managed AI upstream URL configured by an administrator.
 * Managed channels are trusted for intranet/loopback gateways (e.g. internal Ollama/LLM proxy)
 * even when triggered by normal users in `cloud-server` mode, but cloud metadata addresses are
 * always rejected.
 *
 * @param rawUrl Candidate managed upstream URL.
 * @param requireDnsResolution Whether DNS resolution must succeed.
 */
export async function assertAllowedManagedAiUpstreamUrl(
  rawUrl: string,
  requireDnsResolution = true
): Promise<void> {
  if (!String(rawUrl || '').trim()) return;
  await validateAiUpstreamUrl(rawUrl, { allowPrivate: true, requireDnsResolution });
}

/**
 * Resolve the effective `HttpTransport` for an AI upstream call.
 * Uses an explicitly injected test transport when present; otherwise selects a pre-built
 * connection-level SSRF-safe Node transport matching the caller's `allowPrivate` policy.
 *
 * @param c Hono request context.
 * @param deps Shared server runtime dependencies.
 * @param isManaged Whether the target channel is an admin-managed gateway.
 * @returns Effective `HttpTransport` for the upstream request.
 */
export function resolveAiTransport(
  c: Context<AppEnv>,
  deps: AppRuntimeDeps,
  isManaged: boolean
): HttpTransport {
  if (deps.aiTransport) return deps.aiTransport;
  const authUser = c.get('authUser');
  const allowPrivate = isManaged
    || deps.runtimeMode !== 'cloud-server'
    || authUser?.role === 'admin'
    || process.env.YIJING_ALLOW_PRIVATE_AI_URLS === '1';
  return allowPrivate ? deps.privateAllowedAiTransport : deps.publicOnlyAiTransport;
}

/**
 * Enforce managed-AI concurrency and daily quota for non-admin callers, reserving an in-flight slot
 * that the caller must release in a `finally` block.
 *
 * @param c Hono request context.
 * @param deps Shared server runtime dependencies.
 * @param ownerId Caller owner/user id.
 * @param role Caller role (`admin` bypasses quota/concurrency limits).
 * @returns Either `{ ok: true, release }` or `{ ok: false, response }` (HTTP 429).
 */
export function reserveManagedAiSlot(
  c: Context<AppEnv>,
  deps: AppRuntimeDeps,
  ownerId: string,
  role?: 'user' | 'admin' | null
):
  | { ok: true; release: () => void }
  | { ok: false; error: { error: string; code: string; maxConcurrent?: number; quota?: unknown } } {
  if (role === 'admin') {
    return { ok: true, release: () => undefined };
  }
  const aiPolicy = deps.db.ai.getAiPolicy();
  const inFlight = deps.inFlightManagedCalls.get(ownerId) || 0;
  if (inFlight >= aiPolicy.maxConcurrentPerUser) {
    c.header('Retry-After', '2');
    return {
      ok: false,
      error: {
        error: `统一托管 AI 并发请求过多（最多 ${aiPolicy.maxConcurrentPerUser} 个并发），请稍后再试`,
        code: 'MANAGED_AI_CONCURRENCY_EXCEEDED',
        maxConcurrent: aiPolicy.maxConcurrentPerUser
      }
    };
  }
  const quota = deps.db.ai.getManagedAiQuotaStatus(ownerId, role);
  if (quota.dailyLimit > 0 && quota.usedToday + inFlight >= quota.dailyLimit) {
    return {
      ok: false,
      error: {
        error: `今日统一托管 AI 额度已用完（${quota.usedToday}/${quota.dailyLimit}），请明日再试`,
        code: 'MANAGED_AI_QUOTA_EXCEEDED',
        quota
      }
    };
  }
  deps.inFlightManagedCalls.set(ownerId, inFlight + 1);
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      const next = (deps.inFlightManagedCalls.get(ownerId) || 0) - 1;
      if (next > 0) deps.inFlightManagedCalls.set(ownerId, next);
      else deps.inFlightManagedCalls.delete(ownerId);
    }
  };
}

/**
 * Downgrade connectivity probe results that claim success without any non-empty reply text.
 *
 * @param result Connectivity probe result from `testAiConnection`.
 * @returns Original result, or a failed copy with a diagnostic error when reply is blank.
 */
export function withNonEmptyProbeResult<T extends { ok: boolean; reply?: string; error?: string }>(result: T): T {
  if (result.ok && !String(result.reply || '').trim()) {
    return { ...result, ok: false, error: result.error || 'AI 服务返回空回复，无法确认连通性' } as T;
  }
  return result;
}

/**
 * Create request-ID, security headers, CORS, and sliding-window rate-limit middleware.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Hono middleware handler.
 */
export function createSecurityMiddleware(deps: AppRuntimeDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incomingId = String(c.req.header('x-request-id') || '').trim();
    const requestId = /^[a-zA-Z0-9._-]{4,64}$/.test(incomingId) ? incomingId : randomUUID();
    // Direct socket peer first; forwarding headers are only trusted behind an explicit reverse proxy (X-Real-IP takes precedence).
    const socketIp = resolveSocketIp(c);
    const forwardedParts = deps.trustProxy
      ? String(c.req.header('x-forwarded-for') || '')
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
      : [];
    const forwardedIp = forwardedParts.length > 0 ? forwardedParts[forwardedParts.length - 1]! : '';
    const realIp = deps.trustProxy ? String(c.req.header('x-real-ip') || '').trim() : '';
    const proxyIp = deps.trustProxy ? (realIp || forwardedIp) : '';
    const clientIp = normalizeClientIp(proxyIp || socketIp || '127.0.0.1');
    const userAgent = String(c.req.header('user-agent') || '').slice(0, 240);
    const forwardedProto = deps.trustProxy
      ? String(c.req.header('x-forwarded-proto') || '').split(',')[0]?.trim().toLowerCase()
      : '';
    const isSecure = c.req.url.startsWith('https://') || forwardedProto === 'https';

    c.set('requestId', requestId);
    c.set('clientIp', clientIp);
    c.set('userAgent', userAgent);
    c.set('isSecure', isSecure);

    // CORS evaluation: responses always vary on Origin so shared caches never mix CORS modes.
    c.header('Vary', 'Origin');
    const origin = String(c.req.header('origin') || '').trim();
    const reqHost = String(c.req.header('host') || '').trim();
    if (origin) {
      const isLoopbackOrigin = LOOPBACK_ORIGIN_RE.test(origin);
      const isBuiltinTrusted = BUILTIN_TRUSTED_ORIGINS.has(origin);
      const isSameHost = isSameHostOrigin(origin, reqHost, isSecure);
      const isExplicitlyAllowed = deps.corsOrigins.includes(origin);
      const allowed = isLoopbackOrigin
        || isBuiltinTrusted
        || isSameHost
        || deps.corsOrigins.includes('*')
        || isExplicitlyAllowed;
      if (allowed) {
        c.header('Access-Control-Allow-Origin', origin);
        // Never attach credentials for broad wildcard allowlists or generic loopback dev origins.
        if (isSameHost || isBuiltinTrusted || isExplicitlyAllowed) {
          c.header('Access-Control-Allow-Credentials', 'true');
        }
        c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Request-Id, X-Access-Pass');
        c.header('Access-Control-Expose-Headers', 'X-Request-Id, Retry-After, X-RateLimit-Remaining, X-RateLimit-Reset, Content-Disposition');
        c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
    }

    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    c.header('X-Request-Id', requestId);

    if (c.req.method === 'OPTIONS') {
      return c.body(null, 204);
    }

    const path = c.req.path;
    if (path.startsWith('/api/v1/') && path !== '/api/v1/system/health' && path !== '/api/v1/system/ready') {
      const isAuthSensitive = (c.req.method === 'POST' && (
        path === '/api/v1/auth/login'
        || path === '/api/v1/auth/register'
        || path === '/api/v1/auth/access-code/verify'
        || path === '/api/v1/auth/clear-data'
      )) || (c.req.method === 'DELETE' && path === '/api/v1/auth/account')
        || (c.req.method === 'PUT' && path === '/api/v1/auth/profile');
      const limiter = isAuthSensitive ? deps.authLimiter : deps.apiLimiter;
      if (limiter) {
        const check = limiter.check(`${isAuthSensitive ? 'auth' : 'api'}:${clientIp}`);
        c.header('X-RateLimit-Remaining', String(check.remaining));
        c.header('X-RateLimit-Reset', String(Math.ceil(check.resetAt / 1000)));
        if (!check.allowed) {
          c.header('Retry-After', String(check.retryAfterSec));
          return c.json(
            { error: `请求过于频繁，请在 ${check.retryAfterSec} 秒后重试`, code: 'RATE_LIMITED', requestId, retryAfterSec: check.retryAfterSec },
            429
          );
        }
      }
    }

    const isNoStore = path.startsWith('/api/v1/auth/')
      || path.startsWith('/api/v1/ai/configs')
      || path.startsWith('/api/v1/admin/')
      || path.startsWith('/api/v1/sync/');
    if (isNoStore && path !== '/api/v1/auth/policy') {
      c.header('Cache-Control', 'no-store');
    }

    await next();
  };
}

/**
 * Create authentication extraction and Site Access Gate enforcement middleware.
 * Resolves Cookie/Bearer user sessions or `X-Access-Pass`/Cookie guest sandboxes (`guest_<sessionId>`).
 *
 * @param deps Shared server runtime dependencies.
 * @returns Hono middleware handler.
 */
export function createAuthGateMiddleware(deps: AppRuntimeDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const path = c.req.path;
    // Static assets, SPA shells, OpenAPI, and liveness/readiness probes never read auth context.
    if (!path.startsWith('/api/') || path === '/api/v1/system/health' || path === '/api/v1/system/ready') {
      await next();
      return;
    }
    const authToken = extractAuthToken(c.req.header('authorization'), c.req.header('cookie'));
    const authUser = authToken ? deps.db.auth.getSessionUser(authToken) : null;
    const authPolicy = deps.db.auth.getAuthPolicy();
    const rawAccessPassToken = extractAccessPassToken(c.req.header('x-access-pass'), c.req.header('cookie'));
    const accessPass = !authUser && authPolicy.allowAccessCode && rawAccessPassToken
      ? deps.db.auth.getAccessCodeSession(rawAccessPassToken)
      : null;

    const hasSiteAccess = !authPolicy.requireLoginToAccess || Boolean(authUser) || Boolean(accessPass);
    const ownerId = authUser ? authUser.id : (accessPass ? `guest_${accessPass.id}` : 'local');

    c.set('authToken', authToken);
    c.set('authUser', authUser);
    c.set('rawAccessPassToken', rawAccessPassToken);
    c.set('accessPass', accessPass);
    c.set('hasSiteAccess', hasSiteAccess);
    c.set('ownerId', ownerId);

    const isExempt = GATE_EXEMPT_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    if (!hasSiteAccess && path.startsWith('/api/v1/') && !isExempt) {
      return c.json(
        {
          error: authPolicy.allowAccessCode
            ? '本站点已开启访问控制，请登录账号或输入有效访问码后再使用'
            : '本站点已开启登录访问控制，请先登录账号',
          code: 'ACCESS_REQUIRED',
          requestId: c.get('requestId')
        },
        401
      );
    }

    const isPersonalRoute = PERSONAL_ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    if (isPersonalRoute && !authUser && !accessPass) {
      const allowLoopbackLocal = deps.runtimeMode !== 'cloud-server' && isLoopbackClientIp(c.get('clientIp'));
      if (!allowLoopbackLocal) {
        return c.json(
          {
            error: authPolicy.allowAccessCode
              ? '个人数据与 AI 服务需要登录账号或有效访问码'
              : '个人数据与 AI 服务需要登录账号',
            code: 'UNAUTHORIZED',
            requestId: c.get('requestId')
          },
          401
        );
      }
    }

    await next();
  };
}

/**
 * Create strict RBAC middleware for all `/api/v1/admin/*` workspaces requiring an active `admin` user.
 *
 * @returns Hono middleware handler.
 */
export function createAdminGuardMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const authUser = c.get('authUser');
    if (!authUser) {
      throw new HttpStatusError(401, '请先使用管理员账号登录', 'UNAUTHORIZED');
    }
    if (authUser.role !== 'admin' || authUser.status !== 'active') {
      throw new HttpStatusError(403, '无权访问管理后台，仅限活跃管理员操作', 'FORBIDDEN');
    }
    await next();
  };
}
