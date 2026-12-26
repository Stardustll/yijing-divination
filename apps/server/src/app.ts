/**
 * Hono + `@hono/zod-openapi` application factory wiring all `/api/v1/*` routes, `/openapi.json`,
 * security middleware, Drizzle SQLite WAL database, automatic v1.4.3 migration, and graceful lifecycle management.
 * ZERO CLI and ZERO Agent Skill installer routes!
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import type { HttpTransport } from '@yijing/ai';
import type { SystemRuntimeMode } from '@yijing/contracts';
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
import { HttpStatusError } from './security/ssrf.js';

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
}

export interface ServerAppInstance {
  app: OpenAPIHono<AppEnv>;
  db: ServerDatabase;
  runtimeMode: SystemRuntimeMode;
  close: () => void;
}

const SESSION_PURGE_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Create a complete, testable Yijing Divination v2.0 Hono server instance with OpenAPI 3.1 docs,
 * Drizzle SQLite WAL storage, automatic v1.4.3 lossless migration, and full security parity.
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
    version: '2.0.0',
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
    aiTransport: options.aiTransport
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
    return c.json({ error: err.message || '服务器内部错误', code: 'INTERNAL_ERROR', requestId }, 500);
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
      version: '2.0.0',
      description: 'Classical Yijing divination engine, local-first Sync Protocol v3, multi-provider AI SSE, and 5-workspace RBAC governance API.'
    }
  });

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
