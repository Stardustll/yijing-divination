/**
 * `/api/v1/readings/*` routes: cast & save readings, filter/sort ledger, verifications,
 * soft-delete tombstones, AI follow-up history, and CSP-protected HTML export.
 */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { divine, exportChartHtml, type ChartResult } from '@yijing/core';
import {
  CreateReadingRequestSchema,
  ListReadingsQuerySchema,
  UpdateReadingMetaRequestSchema,
  UpsertVerificationRequestSchema
} from '@yijing/contracts';
import { HttpStatusError } from '../security/ssrf.js';
import type { AppEnv, AppRuntimeDeps } from '../middleware/context.js';

/**
 * Mount `/api/v1/readings/*` OpenAPI routes.
 *
 * @param deps Shared server runtime dependencies.
 * @returns Configured `OpenAPIHono` router.
 */
export function createReadingsRoutes(deps: AppRuntimeDeps): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(
    createRoute({
      method: 'get',
      path: '/',
      tags: ['Readings'],
      summary: 'List readings with filtering, search, follow-up filter, sorting, and pagination',
      request: { query: ListReadingsQuerySchema },
      responses: {
        200: { description: 'Paginated readings ledger', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const query = c.req.valid('query');
      const result = deps.db.readings.listReadings(c.get('ownerId'), query);
      return c.json({ ok: true, ...result });
    }
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/',
      tags: ['Readings'],
      summary: 'Cast a new divination reading using @yijing/core and optionally persist it',
      request: {
        body: { content: { 'application/json': { schema: CreateReadingRequestSchema } } }
      },
      responses: {
        200: { description: 'Generated chart and saved record', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const body = c.req.valid('json');
      const ownerId = c.get('ownerId');
      const strategy = body.strategyVersionId
        ? (deps.db.strategies.getStrategyById(body.strategyVersionId, ownerId) ?? deps.db.strategies.getActiveStrategy(ownerId))
        : deps.db.strategies.getActiveStrategy(ownerId);

      const chart = divine({
        mode: body.mode,
        method: body.method,
        question: body.question,
        category: body.category,
        customCategoryName: body.customCategoryName,
        customPrimaryYongshen: body.customPrimaryYongshen,
        lines: body.lines,
        numbers: body.numbers,
        text: body.text,
        seed: body.seed,
        datetime: body.datetime,
        longitude: body.longitude,
        utcOffsetMinutes: body.utcOffsetMinutes,
        useTrueSolarTime: body.useTrueSolarTime,
        dayBoundary: body.dayBoundary,
        ganzhiOverride: body.ganzhiOverride,
        subjectRole: body.subjectRole,
        illnessDuration: body.illnessDuration,
        externalOmen: body.externalOmen,
        strategy: {
          id: strategy.id,
          version: strategy.version,
          name: strategy.name,
          config: strategy.config as unknown as Record<string, unknown>
        }
      });

      const saved = body.save ? deps.db.readings.saveReading(ownerId, chart, strategy.id) : null;
      return c.json({ ok: true, chart, reading: saved, strategy });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/analytics',
      tags: ['Readings'],
      summary: 'Aggregated personal verification accuracy analytics',
      responses: {
        200: { description: 'Verification analytics', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const analytics = deps.db.readings.getVerificationAnalytics(c.get('ownerId'));
      return c.json({ ok: true, analytics });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/{chartId}',
      tags: ['Readings'],
      summary: 'Get reading detail including chart, verification, and AI thread',
      request: { params: z.object({ chartId: z.string().min(1).max(64) }) },
      responses: {
        200: { description: 'Reading detail', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { chartId } = c.req.valid('param');
      const detail = deps.db.readings.getReading(c.get('ownerId'), chartId);
      if (!detail) throw new HttpStatusError(404, `未找到对应卦盘记录: ${chartId}`);
      return c.json({ ok: true, ...detail });
    }
  );

  app.openapi(
    createRoute({
      method: 'patch',
      path: '/{chartId}/meta',
      tags: ['Readings'],
      summary: 'Update personal metadata (starred, tags, remindAt) for a reading',
      request: {
        params: z.object({ chartId: z.string().min(1).max(64) }),
        body: { content: { 'application/json': { schema: UpdateReadingMetaRequestSchema } } }
      },
      responses: {
        200: { description: 'Updated reading record', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } },
        404: { description: 'Reading not found', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { chartId } = c.req.valid('param');
      const body = c.req.valid('json');
      const reading = deps.db.readings.updateReadingMeta(c.get('ownerId'), chartId, body);
      if (!reading) throw new HttpStatusError(404, `未找到对应卦盘记录: ${chartId}`);
      return c.json({ ok: true, reading });
    }
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/{chartId}',
      tags: ['Readings'],
      summary: 'Soft-delete a reading and propagate tombstone to verification & interpretations',
      request: { params: z.object({ chartId: z.string().min(1).max(64) }) },
      responses: {
        200: { description: 'Deletion result', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { chartId } = c.req.valid('param');
      const res = deps.db.readings.deleteReading(c.get('ownerId'), chartId, { soft: true });
      if (!res.deleted) throw new HttpStatusError(404, `未找到对应卦盘记录: ${chartId}`);
      return c.json({ ok: true, ...res });
    }
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/{chartId}/verification',
      tags: ['Readings'],
      summary: 'Upsert verification outcome, score, timing match, and feedback tags for a reading',
      request: {
        params: z.object({ chartId: z.string().min(1).max(64) }),
        body: { content: { 'application/json': { schema: UpsertVerificationRequestSchema } } }
      },
      responses: {
        200: { description: 'Saved verification', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { chartId } = c.req.valid('param');
      const body = c.req.valid('json');
      const verification = deps.db.readings.upsertVerification(c.get('ownerId'), chartId, body);
      return c.json({ ok: true, verification });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/{chartId}/interpretations',
      tags: ['Readings'],
      summary: 'List persisted AI interpretation and follow-up conversation turns for a reading',
      request: { params: z.object({ chartId: z.string().min(1).max(64) }) },
      responses: {
        200: { description: 'Interpretation history', content: { 'application/json': { schema: z.any().openapi({ type: 'object' }) } } }
      }
    }),
    (c) => {
      const { chartId } = c.req.valid('param');
      const detail = deps.db.readings.getReading(c.get('ownerId'), chartId);
      if (!detail) throw new HttpStatusError(404, `未找到对应卦盘记录: ${chartId}`);
      return c.json({ ok: true, items: detail.interpretations });
    }
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/{chartId}/export/html',
      tags: ['Readings'],
      summary: 'Export standalone printable HTML chart with strict Content-Security-Policy',
      request: { params: z.object({ chartId: z.string().min(1).max(64) }) },
      responses: {
        200: { description: 'Standalone HTML document', content: { 'text/html': { schema: z.string() } } }
      }
    }),
    (c) => {
      const { chartId } = c.req.valid('param');
      const detail = deps.db.readings.getReading(c.get('ownerId'), chartId);
      if (!detail) throw new HttpStatusError(404, `未找到对应卦盘记录: ${chartId}`);
      const html = exportChartHtml(detail.chart as unknown as ChartResult, {
        interpretations: detail.interpretations,
        verification: detail.verification
          ? {
              outcome: detail.verification.outcome,
              accuracyScore: detail.verification.accuracyScore ?? undefined,
              timingMatch: detail.verification.timingMatch,
              feedbackTags: detail.verification.feedbackTags,
              actualEvent: detail.verification.actualEvent,
              userNotes: detail.verification.userNotes
            }
          : null
      });
      c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
      c.header('Content-Disposition', `inline; filename="${chartId.replace(/[^A-Za-z0-9._-]/g, '_')}.html"`);
      return c.html(html);
    }
  );

  return app;
}
