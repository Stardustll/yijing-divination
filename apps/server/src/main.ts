/**
 * Production Node 22 HTTP server entrypoint using `@hono/node-server` with graceful shutdown.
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
      `[yijing-server v2] listening on http://${info.address}:${info.port} (mode=${instance.runtimeMode})`
    );
  }
);

let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[yijing-server v2] received ${signal}, shutting down...`);
  if ('closeIdleConnections' in httpServer && typeof httpServer.closeIdleConnections === 'function') {
    httpServer.closeIdleConnections();
  }
  const forceTimer = setTimeout(() => {
    if ('closeAllConnections' in httpServer && typeof httpServer.closeAllConnections === 'function') {
      httpServer.closeAllConnections();
    }
    instance.close();
    process.exit(0);
  }, 7500);
  forceTimer.unref();
  httpServer.close(() => {
    clearTimeout(forceTimer);
    instance.close();
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
