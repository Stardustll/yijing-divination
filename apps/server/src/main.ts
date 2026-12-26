/**
 * Production Node 24 HTTP server entrypoint using `@hono/node-server` with graceful shutdown.
 */
import { serve } from '@hono/node-server';
import { createServerApp } from './app.js';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT) || 3864;

const instance = createServerApp();

const httpServer = serve(
  {
    fetch: instance.app.fetch,
    hostname: host,
    port
  },
  (info) => {
    console.log(
      `[yijing-server v2] listening on http://${info.address}:${info.port} (mode=${instance.runtimeMode}, v1Migrated=${instance.db.client.v1Migration.migrated})`
    );
  }
);

const shutdown = (signal: string) => {
  console.log(`[yijing-server v2] received ${signal}, shutting down...`);
  httpServer.close(() => {
    instance.close();
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
