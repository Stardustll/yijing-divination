# syntax=docker/dockerfile:1.7

# Stage 1: Build @yijing/server, @yijing/web, and all shared workspace packages
FROM --platform=$BUILDPLATFORM node:22.22.2-alpine AS builder
WORKDIR /workspace

RUN corepack enable && corepack prepare pnpm@11.24.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json turbo.json ./
COPY scripts/version.mjs scripts/version.mjs
COPY packages/core/package.json packages/core/
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/
COPY packages/ai/package.json packages/ai/
COPY packages/sync/package.json packages/sync/
COPY packages/app-features/package.json packages/app-features/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
COPY apps/mobile/package.json apps/mobile/

RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm config set store-dir /root/.local/share/pnpm/store && \
    pnpm install --frozen-lockfile --filter @yijing/server... --filter @yijing/web...

COPY packages/core packages/core
COPY packages/contracts packages/contracts
COPY packages/ui packages/ui
COPY packages/ai packages/ai
COPY packages/sync packages/sync
COPY packages/app-features packages/app-features
COPY apps/server apps/server
COPY apps/web apps/web

RUN pnpm --filter @yijing/server... --filter @yijing/web... build \
 && pnpm deploy --filter @yijing/server --prod --legacy /stage

# Stage 2: Minimal non-root Node 22 runtime serving both /api/v1/* and the React 19 Web SPA
FROM node:22.22.2-alpine AS runtime
LABEL org.opencontainers.image.title="yijing-divination" \
      org.opencontainers.image.description="Yijing Divination v2.0 Hono + Drizzle SQLite WAL API, Sync v3 server, and built React 19 Web SPA" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app

RUN addgroup -g 1001 -S yijing \
 && adduser -u 1001 -S yijing -G yijing \
 && mkdir -p /data /app/apps/web \
 && chown -R yijing:yijing /app /data

COPY --from=builder --chown=yijing:yijing /stage /app
COPY --from=builder --chown=yijing:yijing /workspace/apps/web/dist /app/apps/web/dist

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3864 \
    YIJING_SERVER_MODE=cloud-server \
    YIJING_DB_PATH=/data/yijing.db \
    YIJING_WEB_DIST_DIR=/app/apps/web/dist \
    YIJING_TRUST_PROXY=0

VOLUME ["/data"]
EXPOSE 3864

USER yijing

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3864) + '/api/v1/system/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/main.js"]
