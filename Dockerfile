# syntax=docker/dockerfile:1.7

# Stage 1: Prepare clean production runtime tree (zero external npm dependencies)
FROM node:24.19.0-alpine AS builder
WORKDIR /stage

COPY package.json ./
COPY src ./src
COPY web ./web
COPY skill ./skill

# Verify built-in astronomical calendar, probability, and 6 classical cases at build time
RUN node src/cli.mjs --selfcheck

# Stage 2: Minimal non-root production runtime
FROM node:24.19.0-alpine AS runtime
LABEL org.opencontainers.image.title="yijing-divination" \
      org.opencontainers.image.description="Zero-dependency classical Yijing divination engine, AI strategy workbench, and multi-tenant sync server" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app

# Create dedicated non-root user and persistent data directory
RUN addgroup -g 1001 -S yijing \
 && adduser -u 1001 -S yijing -G yijing \
 && mkdir -p /data \
 && chown -R yijing:yijing /app /data

COPY --from=builder --chown=yijing:yijing /stage /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3864 \
    YIJING_SERVER_MODE=cloud-server \
    YIJING_DB_PATH=/data/yijing.db \
    YIJING_TRUST_PROXY=0

VOLUME ["/data"]
EXPOSE 3864

USER yijing

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3864) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.mjs"]
