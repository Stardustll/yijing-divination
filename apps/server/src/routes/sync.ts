/**
 * `/api/v1/sync/*` routes implementing Sync Protocol v3:
 * - `GET /preflight` returning server entity keys, updatedAt, contentHash, and monotonic serverCursor
 * - `POST /preflight` computing push/pull delta counts and conflict pairs against submitted localKeys
 * - `POST /push-pull` executing LWW + tombstones + clientUid idempotency + conflictDecisions (`local|cloud|both`) + encrypted API key sync.
 */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  SyncPreflightRequestSchema,
  SyncPreflightResponseSchema,
  SyncPushPullRequestSchema,
  SyncPushPullResponseSchema
} from '@yijing/contracts';
import { HttpStatusError } from '../security/ssrf.js';
import type { AppEnv, AppRuntimeDeps } from '../middleware/context.js';

/**
 * Mount `/api/v1/sync/*` OpenAPI routes.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Configured `OpenAPIHono` router.
 */
export function createSyncRoutes(deps: AppRuntimeDeps): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>();

  const requireAuthenticatedUser = (authUser: { id: string } | null) => {
    if (!authUser) {
      throw new HttpStatusError(401, '双向云同步必须绑定已登录用户账号', 'UNAUTHORIZED');
    }
    return authUser;
  };

  app.openapi(
    createRoute({
      method: 'get',
      path: '/preflight',
      tags: ['Sync'],
      summary: 'Fetch cloud entity keys, updatedAt, contentHash, and monotonic serverCursor (Sync v3)',
      request: {
        query: z.object({ cursor: z.string().regex(/^(?:0|[1-9]\d{0,14})$/).default('0') })
      },
      responses: {
        200: {
          description: 'Cloud preflight key summary',
          content: { 'application/json': { schema: SyncPreflightResponseSchema } }
        }
      }
    }),
    (c) => {
      const user = requireAuthenticatedUser(c.get('authUser'));
      const { cursor } = c.req.valid('query');
      return c.json(deps.db.sync.getPreflight(user.id, { cursor: Number(cursor) }));
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/preflight',
      tags: ['Sync'],
      summary: 'Compare local entity keys against cloud keys to compute conflicts and push/pull counts (Sync v3)',
      request: {
        body: { content: { 'application/json': { schema: SyncPreflightRequestSchema } } }
      },
      responses: {
        200: {
          description: 'Computed preflight diff and conflicts',
          content: { 'application/json': { schema: SyncPreflightResponseSchema } }
        }
      }
    }),
    (c) => {
      const user = requireAuthenticatedUser(c.get('authUser'));
      const body = c.req.valid('json');
      return c.json(deps.db.sync.getPreflight(user.id, { cursor: body.cursor, localKeys: body.localKeys }));
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/push-pull',
      tags: ['Sync'],
      summary: 'Bidirectional Sync v3 push-pull with monotonic syncSeq cursor, tombstones, conflict decisions, and encrypted API key sync',
      request: {
        body: { content: { 'application/json': { schema: SyncPushPullRequestSchema } } }
      },
      responses: {
        200: {
          description: 'Merged sync delta, nextCursor, merge report, and strategyDeployment',
          content: { 'application/json': { schema: SyncPushPullResponseSchema } }
        }
      }
    }),
    (c) => {
      const user = requireAuthenticatedUser(c.get('authUser'));
      const body = c.req.valid('json');
      return c.json(deps.db.sync.pushPull(user.id, body));
    }
  );

  return app;
}
