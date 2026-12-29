/**
 * `/api/v1/system/*` routes: health, readiness, runtime info, active announcements, classical meta, and 64-hexagram lookup.
 */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { getHexagramDetail, getMeta, IMMUTABLE_LAWS, STRATEGY_BOUNDS } from '@yijing/core';
import { CONTEXT_WINDOW_PRESETS, PROVIDER_PRESETS, REASONING_EFFORT_PRESETS } from '@yijing/ai';
import {
  AnnouncementRecordSchema,
  AuthPolicySchema,
  SYNC_PROTOCOL_VERSION,
  SystemHealthStatusSchema,
  SystemReadyStatusSchema
} from '@yijing/contracts';
import { hasVaultKey } from '../security/vault.js';
import type { AppEnv, AppRuntimeDeps } from '../middleware/context.js';
import { HttpStatusError } from '../security/ssrf.js';

/**
 * Mount `/api/v1/system/*` OpenAPI routes.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Configured `OpenAPIHono` router.
 */
export function createSystemRoutes(deps: AppRuntimeDeps): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(
    createRoute({
      method: 'get',
      path: '/health',
      tags: ['System'],
      summary: 'Service health and vault status',
      responses: {
        200: {
          description: 'Health status',
          content: { 'application/json': { schema: SystemHealthStatusSchema } }
        },
        503: {
          description: 'Database degraded',
          content: { 'application/json': { schema: SystemHealthStatusSchema } }
        }
      }
    }),
    (c) => {
      let dbOk = true;
      let activeStrategyVersion = 1;
      try {
        deps.db.client.sqlite.prepare('SELECT 1').get();
        activeStrategyVersion = deps.db.strategies.getGlobalDefaultStrategy().version;
      } catch {
        dbOk = false;
      }
      const vaultActive = hasVaultKey(deps.db.client.masterKey);
      return c.json({
        ok: dbOk,
        status: dbOk ? ('healthy' as const) : ('degraded' as const),
        service: 'yijing-divination' as const,
        version: deps.version,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        runtimeMode: deps.runtimeMode,
        uptimeSec: Math.max(0, Math.floor((Date.now() - deps.startedAtMs) / 1000)),
        serverTime: new Date().toISOString(),
        db: { ok: dbOk, encryptedVault: vaultActive },
        vault: { active: vaultActive, source: deps.db.client.keyringStatus.source },
        activeStrategyVersion
      }, dbOk ? 200 : 503);
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/ready',
      tags: ['System'],
      summary: 'Readiness check for database and classical corpus',
      responses: {
        200: {
          description: 'Readiness probe',
          content: { 'application/json': { schema: SystemReadyStatusSchema } }
        },
        503: {
          description: 'Service not ready',
          content: { 'application/json': { schema: SystemReadyStatusSchema } }
        }
      }
    }),
    (c) => {
      let dbOk = true;
      let corpusOk = true;
      try {
        deps.db.client.sqlite.prepare('SELECT 1').get();
      } catch {
        dbOk = false;
      }
      try {
        corpusOk = getMeta().hexagramsSummary.length === 64;
      } catch {
        corpusOk = false;
      }
      const ready = dbOk && corpusOk;
      return c.json({ ok: ready, ready, checks: { database: dbOk, corpus: corpusOk } }, ready ? 200 : 503);
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/info',
      tags: ['System'],
      summary: 'Runtime mode, auth policy, active announcements, and protocol metadata',
      responses: {
        200: {
          description: 'System runtime info',
          content: {
            'application/json': {
              schema: z.object({
                ok: z.literal(true),
                version: z.string(),
                runtimeMode: z.string(),
                protocolVersion: z.number(),
                authPolicy: AuthPolicySchema,
                announcements: z.array(AnnouncementRecordSchema),
                accessRequired: z.boolean()
              })
            }
          }
        }
      }
    }),
    (c) => {
      const authUser = c.get('authUser');
      return c.json({
        ok: true as const,
        version: deps.version,
        runtimeMode: deps.runtimeMode,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        authPolicy: deps.db.auth.getAuthPolicy(),
        announcements: deps.db.admin.listActiveAnnouncements(Boolean(authUser)),
        accessRequired: !c.get('hasSiteAccess')
      });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/announcements',
      tags: ['System'],
      summary: 'Active announcements filtered by current audience',
      responses: {
        200: {
          description: 'Active announcements',
          content: {
            'application/json': {
              schema: z.object({
                ok: z.literal(true),
                items: z.array(AnnouncementRecordSchema)
              })
            }
          }
        }
      }
    }),
    (c) => {
      const items = deps.db.admin.listActiveAnnouncements(Boolean(c.get('authUser')));
      return c.json({ ok: true as const, items });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/meta',
      tags: ['System'],
      summary: 'Classical divination corpus metadata, strategy bounds, and AI presets',
      responses: {
        200: {
          description: 'System metadata',
          content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } }
        }
      }
    }),
    (c) =>
      c.json({
        ok: true,
        ...getMeta(),
        immutableLaws: IMMUTABLE_LAWS,
        strategyBounds: STRATEGY_BOUNDS,
        providerPresets: PROVIDER_PRESETS,
        contextWindowPresets: CONTEXT_WINDOW_PRESETS,
        reasoningEffortPresets: REASONING_EFFORT_PRESETS
      })
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/hexagrams/{number}',
      tags: ['System'],
      summary: 'Detailed classical text and static Najia for one of the 64 hexagrams',
      request: {
        params: z.object({ number: z.coerce.number().int().min(1).max(64) })
      },
      responses: {
        200: {
          description: 'Hexagram detail',
          content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } }
        }
      }
    }),
    (c) => {
      const { number } = c.req.valid('param');
      const detail = getHexagramDetail(number);
      if (!detail) throw new HttpStatusError(404, `未找到第 ${number} 卦`);
      return c.json({ ok: true, hexagram: detail });
    }
  );

  return app;
}
