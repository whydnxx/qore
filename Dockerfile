# No package has code for one processor type, so an image for another type can use what is installed and built here.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5-alpine AS manifests
WORKDIR /app
# The lockfile covers every package, so installing needs each package.json, and nothing else.
COPY package.json bun.lock bunfig.toml ./
COPY apps/api/package.json apps/api/
COPY apps/docs/package.json apps/docs/
COPY apps/preview/package.json apps/preview/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/
COPY packages/reporter/package.json packages/reporter/
COPY packages/shared/package.json packages/shared/

FROM manifests AS web
RUN bun install --frozen-lockfile --filter @qore/web
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN bun run --filter @qore/web build

FROM manifests AS server
RUN bun install --frozen-lockfile --production --filter @qore/api

FROM oven/bun:1.4.5-alpine
WORKDIR /app
COPY --from=server /app ./
COPY packages/shared/src packages/shared/src
COPY apps/api/src apps/api/src
COPY --from=web /app/apps/web/dist apps/web/dist
COPY LICENSE ADDITIONAL-TERMS.md TRADEMARKS.md ./
ENV NODE_ENV=production PORT=8080 FILES_DIR=/data/files
RUN mkdir -p /data/files && chown -R bun:bun /data
VOLUME /data/files
USER bun
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- "http://127.0.0.1:$PORT/api/v1/health" || exit 1
CMD ["bun", "apps/api/src/main.ts"]
