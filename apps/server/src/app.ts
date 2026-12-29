/**
 * Hono + `@hono/zod-openapi` application factory wiring all `/api/v1/*` routes, `/openapi.json`,
 * security middleware, Drizzle SQLite WAL database, and graceful lifecycle management.
 * ZERO CLI and ZERO Agent Skill installer routes!
 */
import { existsSync, realpathSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { OpenAPIHono } from '@hono/zod-openapi';
import { sanitizeSecretText } from '@yijing/ai';
import type { HttpTransport } from '@yijing/ai';
import { APP_VERSION, type SystemRuntimeMode } from '@yijing/contracts';
import { createServerDatabase, type ServerDatabase } from './db/index.js';
import {
  createAuthGateMiddleware,
  createSecurityMiddleware,
  type AppEnv,
  type AppRuntimeDeps
} from './middleware/context.js';
import { createAdminRoutes } from './routes/admin.js';
import { createAiRoutes } from './routes/ai.js';
import { createAuthRoutes } from './routes/auth.js';
import { createReadingsRoutes } from './routes/readings.js';
import { createStrategiesRoutes } from './routes/strategies.js';
import { createSyncRoutes } from './routes/sync.js';
import { createSystemRoutes } from './routes/system.js';
import { createAccountLockGuard, createRateLimiter } from './security/rate-limiter.js';
import { createSafeNodeAiTransport, HttpStatusError } from './security/ssrf.js';

export interface CreateServerAppOptions {
  dbPath?: string;
  db?: ServerDatabase;
  keyring?: boolean;
  masterKey?: string;
  runtimeMode?: SystemRuntimeMode;
  trustProxy?: boolean;
  corsOrigins?: string | string[];
  adminUsername?: string;
  adminPassword?: string;
  adminDisplayName?: string;
  rateLimit?:
    | false
    | {
        disabled?: boolean;
        windowMs?: number;
        authWindowMs?: number;
        authMax?: number;
        apiWindowMs?: number;
        apiMax?: number;
        accountLockMax?: number;
        accountLockWindowMs?: number;
      };
  aiTransport?: HttpTransport;
  /** Optional built `apps/web/dist` directory for static SPA hosting (`false` disables hosting). */
  webDistDir?: string | false;
}

export interface ServerAppInstance {
  app: OpenAPIHono<AppEnv>;
  db: ServerDatabase;
  runtimeMode: SystemRuntimeMode;
  close: () => void;
}

const SESSION_PURGE_INTERVAL_MS = 15 * 60 * 1000;
const DEFAULT_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
const LARGE_BODY_LIMIT_BYTES = 32 * 1024 * 1024;
const LARGE_BODY_ROUTE_PATHS = new Set([
  '/api/v1/admin/system-data/restore'
]);

/**
 * Build the structured 413 response for oversized request bodies.
 *
 * @param c Hono request context with requestId already populated by security middleware.
 * @returns JSON 413 response.
 */
function payloadTooLargeResponse(c: Context<AppEnv>) {
  return c.json(
    { error: '请求体超过大小上限', code: 'PAYLOAD_TOO_LARGE', requestId: c.get('requestId') },
    413
  );
}

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

function resolveWebDistDir(option?: string | false): string | null {
  if (option === false) return null;
  const configured = typeof option === 'string' && option.trim()
    ? resolve(option.trim())
    : (process.env.YIJING_WEB_DIST_DIR?.trim()
      ? resolve(process.env.YIJING_WEB_DIST_DIR.trim())
      : resolve(dirname(fileURLToPath(import.meta.url)), '../../web/dist'));
  if (!existsSync(join(configured, 'index.html'))) return null;
  return realpathSync.native(configured);
}

/**
 * Create a complete, testable Yijing Divination v2.0 Hono server instance with OpenAPI 3.1 docs,
 * Drizzle SQLite WAL storage, and full security parity.
 *
 * @param options Database path, runtime mode, security/rate-limit settings, and optional AI transport.
 * @returns App instance containing Hono `app`, `db`, `runtimeMode`, and `close()`.
 */
export function createServerApp(options: CreateServerAppOptions = {}): ServerAppInstance {
  const startedAtMs = Date.now();
  const rawEnvMode = String(process.env.YIJING_SERVER_MODE || '').trim();
  const envMode: SystemRuntimeMode = rawEnvMode === 'cloud' || rawEnvMode === 'cloud-server'
    ? 'cloud-server'
    : (rawEnvMode === 'desktop' ? 'desktop' : (rawEnvMode === 'local-app' ? 'local-app' : 'web-server'));
  const runtimeMode = options.runtimeMode ?? envMode;

  if (runtimeMode === 'cloud-server') {
    const adminPwd = String(options.adminPassword ?? process.env.YIJING_ADMIN_PASSWORD ?? '').trim();
    if (adminPwd.length < 12) {
      throw new Error('云端服务要求配置至少 12 位的 YIJING_ADMIN_PASSWORD；现有账号不会被重置');
    }
  }

  const ownsDb = !options.db;
  const db = options.db ?? createServerDatabase({
    dbPath: options.dbPath,
    keyring: options.keyring,
    masterKey: options.masterKey
  });

  db.auth.ensureDefaultAdmin({
    username: options.adminUsername,
    password: options.adminPassword,
    displayName: options.adminDisplayName
  });

  const trustProxy = options.trustProxy ?? (process.env.YIJING_TRUST_PROXY === '1' || process.env.YIJING_TRUST_PROXY === 'true');
  const rawCors = options.corsOrigins !== undefined ? options.corsOrigins : (process.env.YIJING_CORS_ORIGINS || '');
  const corsOrigins = Array.isArray(rawCors)
    ? rawCors.map((s) => s.trim()).filter(Boolean)
    : String(rawCors || '').split(',').map((s) => s.trim()).filter(Boolean);

  const rl = options.rateLimit;
  const rlObj = typeof rl === 'object' && rl ? rl : undefined;
  const rlDisabled = rl === false
    || rlObj?.disabled === true
    || process.env.YIJING_DISABLE_RATE_LIMIT === '1'
    || process.env.YIJING_DISABLE_RATE_LIMIT === 'true';
  const defaultWindowMs = Number(rlObj?.windowMs) || Number(process.env.YIJING_RATE_LIMIT_WINDOW_MS) || 60000;

  const deps: AppRuntimeDeps = {
    db,
    runtimeMode,
    startedAtMs,
    version: APP_VERSION,
    trustProxy,
    corsOrigins,
    authLimiter: rlDisabled
      ? null
      : createRateLimiter({
          windowMs: Number(rlObj?.authWindowMs) || defaultWindowMs,
          maxRequests: Number(rlObj?.authMax) || Number(process.env.YIJING_RATE_LIMIT_AUTH_MAX) || 30
        }),
    apiLimiter: rlDisabled
      ? null
      : createRateLimiter({
          windowMs: Number(rlObj?.apiWindowMs) || defaultWindowMs,
          maxRequests: Number(rlObj?.apiMax) || Number(process.env.YIJING_RATE_LIMIT_API_MAX) || 300
        }),
    loginLock: createAccountLockGuard({
      disabled: rlDisabled,
      maxFailures: Number(rlObj?.accountLockMax) || Number(process.env.YIJING_LOGIN_LOCK_MAX) || 10,
      windowMs: Number(rlObj?.accountLockWindowMs) || Number(process.env.YIJING_LOGIN_LOCK_WINDOW_MS) || 15 * 60 * 1000
    }),
    inFlightManagedCalls: new Map(),
    aiTransport: options.aiTransport,
    privateAllowedAiTransport: createSafeNodeAiTransport({ allowPrivate: true }),
    publicOnlyAiTransport: createSafeNodeAiTransport({ allowPrivate: false })
  };

  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const firstIssue = result.error.issues[0];
        const msg = firstIssue ? `${firstIssue.path.join('.') || 'body'}: ${firstIssue.message}` : '请求参数校验失败';
        return c.json(
          {
            error: msg,
            code: 'VALIDATION_ERROR',
            requestId: c.get('requestId'),
            details: result.error.issues
          },
          400
        );
      }
      return undefined;
    }
  });

  app.use('*', createSecurityMiddleware(deps));
  const defaultBodyLimit = bodyLimit({ maxSize: DEFAULT_BODY_LIMIT_BYTES, onError: payloadTooLargeResponse });
  const largeBodyLimit = bodyLimit({ maxSize: LARGE_BODY_LIMIT_BYTES, onError: payloadTooLargeResponse });
  app.use('*', (c, next) => {
    const limiter = LARGE_BODY_ROUTE_PATHS.has(c.req.path) ? largeBodyLimit : defaultBodyLimit;
    return limiter(c, next);
  });
  app.use('*', createAuthGateMiddleware(deps));

  app.onError((err, c) => {
    const requestId = c.get('requestId');
    if (err instanceof HttpStatusError) {
      return c.json(
        {
          error: err.message,
          code: err.code,
          requestId,
          details: err.details
        },
        err.statusCode as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502
      );
    }
    const status = (err as { status?: number })?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return c.json({ error: err.message || '请求格式错误', requestId }, status as 400);
    }
    console.error(`[yijing-server] unhandled error requestId=${requestId}:`, sanitizeSecretText(err instanceof Error ? err.stack || err.message : String(err)));
    return c.json({ error: '服务器内部错误', code: 'INTERNAL_ERROR', requestId }, 500);
  });

  app.route('/api/v1/system', createSystemRoutes(deps));
  app.route('/api/v1/auth', createAuthRoutes(deps));
  app.route('/api/v1/readings', createReadingsRoutes(deps));
  app.route('/api/v1/ai', createAiRoutes(deps));
  app.route('/api/v1/strategies', createStrategiesRoutes(deps));
  app.route('/api/v1/sync', createSyncRoutes(deps));
  app.route('/api/v1/admin', createAdminRoutes(deps));

  app.doc('/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Yijing Divination v2 API',
      version: APP_VERSION,
      description: 'Classical Yijing divination engine, local-first Sync Protocol v3, multi-provider AI SSE, and 5-workspace RBAC governance API.'
    }
  });

  const webDistRoot = resolveWebDistDir(options.webDistDir);
  if (webDistRoot) {
    const indexHtmlPath = join(webDistRoot, 'index.html');
    app.on(['GET', 'HEAD'], '*', async (c, next) => {
      const reqPath = c.req.path;
      if (reqPath === '/api' || reqPath.startsWith('/api/') || reqPath === '/openapi.json') {
        return next();
      }

      const rawPathOnly = c.req.url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, '').split(/[?#]/, 1)[0] || '/';
      let decodedRaw: string;
      let decodedPath: string;
      try {
        decodedRaw = decodeURIComponent(rawPathOnly);
        decodedPath = decodeURIComponent(reqPath);
      } catch {
        return c.json({ error: 'Invalid path encoding', requestId: c.get('requestId') }, 400);
      }

      const isForbiddenPath = (p: string) =>
        p.includes('\0')
        || p.includes('\\')
        || p.split('/').some((seg) => seg === '..' || seg.startsWith('.'));

      const isInsideDistRoot = (targetPath: string) => {
        const rel = relative(webDistRoot, targetPath);
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
      };

      if (isForbiddenPath(decodedRaw) || isForbiddenPath(decodedPath)) {
        return c.json({ error: 'Forbidden path', requestId: c.get('requestId') }, 403);
      }

      const relPath = decodedPath.replace(/^\/+/, '');
      const candidate = resolve(webDistRoot, relPath);
      if (!isInsideDistRoot(candidate)) {
        return c.json({ error: 'Forbidden path', requestId: c.get('requestId') }, 403);
      }

      const sendFile = async (filePath: string, cacheControl: string) => {
        const fileStat = await stat(filePath);
        const etag = `W/"${fileStat.size.toString(16)}-${Math.floor(fileStat.mtimeMs).toString(16)}"`;
        c.header('ETag', etag);
        c.header('Cache-Control', cacheControl);
        if (c.req.header('if-none-match') === etag) {
          return c.body(null, 304);
        }
        const mime = STATIC_MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
        c.header('Content-Type', mime);
        if (c.req.method === 'HEAD') return c.body(null, 200);
        return c.body(await readFile(filePath), 200);
      };

      if (relPath && existsSync(candidate)) {
        const realCandidate = await realpath(candidate);
        if (!isInsideDistRoot(realCandidate)) {
          return c.json({ error: 'Forbidden path', requestId: c.get('requestId') }, 403);
        }
        if ((await stat(realCandidate)).isFile()) {
          const cacheControl = relPath === 'index.html' || relPath === 'sw.js'
            ? 'no-cache'
            : (relPath.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
          return await sendFile(realCandidate, cacheControl);
        }
      }

      if (relPath.startsWith('assets/') || (relPath && extname(relPath) !== '')) {
        return c.json({ error: 'Not Found', path: reqPath, requestId: c.get('requestId') }, 404);
      }

      return await sendFile(indexHtmlPath, 'no-cache');
    });
  }

  app.notFound((c) => c.json({ error: 'Not Found', path: c.req.path, requestId: c.get('requestId') }, 404));

  const purgeTimer = setInterval(() => {
    try {
      db.auth.purgeExpiredSessions();
    } catch {
      // Ignore transient cleanup error on shutdown.
    }
  }, SESSION_PURGE_INTERVAL_MS);
  purgeTimer.unref();

  return {
    app,
    db,
    runtimeMode,
    close: () => {
      clearInterval(purgeTimer);
      if (ownsDb) db.close();
    }
  };
}
