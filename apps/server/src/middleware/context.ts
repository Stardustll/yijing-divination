/**
 * Shared Hono application environment types, route context helpers, and security/CORS/auth middleware.
 */
import { randomUUID } from 'node:crypto';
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
 * Create request-ID, security headers, CORS, and sliding-window rate-limit middleware.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Hono middleware handler.
 */
export function createSecurityMiddleware(deps: AppRuntimeDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incomingId = String(c.req.header('x-request-id') || '').trim();
    const requestId = /^[a-zA-Z0-9._-]{4,64}$/.test(incomingId) ? incomingId : randomUUID();
    const forwardedIp = deps.trustProxy
      ? String(c.req.header('x-forwarded-for') || '').split(',')[0]?.trim()
      : '';
    const clientIp = (forwardedIp || String(c.req.header('x-real-ip') || '127.0.0.1')).replace(/^::ffff:/, '');
    const userAgent = String(c.req.header('user-agent') || '').slice(0, 240);
    const forwardedProto = deps.trustProxy
      ? String(c.req.header('x-forwarded-proto') || '').split(',')[0]?.trim().toLowerCase()
      : '';
    const isSecure = c.req.url.startsWith('https://') || forwardedProto === 'https';

    c.set('requestId', requestId);
    c.set('clientIp', clientIp);
    c.set('userAgent', userAgent);
    c.set('isSecure', isSecure);

    // CORS evaluation
    const origin = String(c.req.header('origin') || '').trim();
    const reqHost = String(c.req.header('host') || '').trim();
    if (origin) {
      const isSameHost = Boolean(reqHost) && (origin === `http://${reqHost}` || origin === `https://${reqHost}`);
      const allowed = LOOPBACK_ORIGIN_RE.test(origin)
        || BUILTIN_TRUSTED_ORIGINS.has(origin)
        || isSameHost
        || deps.corsOrigins.includes('*')
        || deps.corsOrigins.includes(origin);
      c.header('Vary', 'Origin');
      if (allowed) {
        c.header('Access-Control-Allow-Origin', origin);
        if (isSameHost || BUILTIN_TRUSTED_ORIGINS.has(origin) || deps.corsOrigins.includes(origin)) {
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
      )) || (c.req.method === 'DELETE' && path === '/api/v1/auth/account');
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

    const path = c.req.path;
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
