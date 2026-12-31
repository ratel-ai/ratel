# syntax=docker/dockerfile:1
# Build context: repository root.
#   docker build -f web/Dockerfile --target oss -t ratel-oss:spike .
#   docker build -f web/Dockerfile --target cloud -t ratel:cloud .

# Debian 13 (trixie, glibc 2.41): the @ratel-ai/sdk linux prebuild needs glibc 2.39+, which
# bookworm (2.36) does not have.
FROM node:24-trixie-slim AS base
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
WORKDIR /app
# `next build` sends no usage data to Vercel from this image, nor the demo built from it.
ENV NEXT_TELEMETRY_DISABLED=1

# --- deps: workspace manifests only, then filtered install -----------------
FROM base AS deps
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY web/package.json web/
COPY mcp-apps/package.json mcp-apps/
COPY packages/brand/package.json packages/brand/
COPY packages/design-system/package.json packages/design-system/
COPY ee/package.json ee/

# Hoisted node_modules, in the image only: `next build` with `output: "standalone"` traces real
# files and does not recreate pnpm's symlinks for serverExternalPackages, so with the workspace's
# isolated linker the native @ratel-ai/sdk addon would land only under .pnpm and fail to load at
# runtime. The lockfile is linker-independent, so the workspace itself stays isolated.
RUN pnpm install --frozen-lockfile --config.node-linker=hoisted --filter @ratel/platform... --filter @ratel/ee...
# Fail on native-addon or base-image ABI drift before the slower Next build.
RUN cd web && node -e 'import("@ratel-ai/sdk")' && node -e 'import("@resvg/resvg-js")'

# --- source: app + shared packages only (ee/ stays out until build-cloud) ---
FROM deps AS source
COPY web web
COPY mcp-apps mcp-apps
COPY packages/brand packages/brand
COPY packages/design-system packages/design-system
COPY scripts/link-ee.mjs scripts/
# Next deploymentId (next.config.ts): CI passes the image tag, so each deploy has its own id and
# tabs from an older deploy reload. Empty = unset (local). Both editions build from here.
ARG NEXT_DEPLOYMENT_ID=
ENV NEXT_DEPLOYMENT_ID=$NEXT_DEPLOYMENT_ID
# No Turbopack cache on disk (next.config.ts): no later build can read it from a layer, and the
# write makes a build on 4 CPUs about 20 s slower.
ENV BUILD_CACHE=0

# --- build-oss: strip commercial routes, never had ee/ source -------------
FROM source AS build-oss
ARG RATEL_COMPOSITION=oss
ENV RATEL_COMPOSITION=${RATEL_COMPOSITION}
RUN rm -rf "web/src/app/(ee)"
# SKIP_TYPECHECK=1 (--build-arg) skips the type check of `next build` (next.config.ts), about half
# of its time. Set it only where another job checks the types of the same source. Default: check.
ARG SKIP_TYPECHECK=
# NODE_OPTIONS raises the heap to 6 GB, as build-cloud does: the Next type-check worker needs
# more than 4 GB.
# NEXT_SERVER_ACTIONS_ENCRYPTION_KEY (optional BuildKit secret `server_actions_key`): the same key
# in each build gives the same server action ids and the same client chunks for the same source,
# so a tab from an older deploy can still call them. Without it, Next makes a new random key per
# build. A secret, never an ARG or ENV: it must not be in the image history.
RUN --mount=type=secret,id=server_actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY \
  NODE_OPTIONS=--max-old-space-size=6144 pnpm --filter @ratel/platform build
# The MCP Apps views (@ratel/mcp-apps, built first) are read from disk at runtime
# (lib/mcp/apps/load.ts): the server build copies them into .next/server/assets.
# Without the file the server runs and serves no views, with only a warning in the
# log: fail the build instead.
RUN ls web/.next/standalone/web/.next/server/assets/views.*.json
# The RQL parser loads pgsql-ast-parser in a worker thread at run time: start one worker from the
# standalone output and parse one query, or fail the build.
RUN node web/scripts/check-rql-parser.mjs web/.next/standalone/web

# --- build-cloud: bring in commercial modules -----------------------------
FROM source AS build-cloud
ARG RATEL_COMPOSITION=cloud
ENV RATEL_COMPOSITION=${RATEL_COMPOSITION}
# node_modules is dockerignored, so this merges the source in beside the links
# the deps stage already created for @ratel/ee.
COPY ee ee
# BROWSER_SOURCEMAPS=1 emits browser source maps (next.config.ts); the last step below hands them
# to the edition and deletes them before anything reaches the runtime image.
# The server action key: as in build-oss.
# SKIP_TYPECHECK: as in build-oss.
ARG SKIP_TYPECHECK=
# 6 GB heap: the type check of the Cloud tree (core + ee) ran out of 4 GB (as the CI test jobs).
RUN --mount=type=secret,id=server_actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY \
  BROWSER_SOURCEMAPS=1 NODE_OPTIONS=--max-old-space-size=6144 pnpm --filter @ratel/platform build
# As in build-oss: the MCP Apps views and the RQL parser must be in the standalone output.
RUN ls web/.next/standalone/web/.next/server/assets/views.*.json
RUN node web/scripts/check-rql-parser.mjs web/.next/standalone/web
# The deploy step: bundled runners and their SQL, because the runtime image has no tsx or source.
RUN node ee/src/src/db/bundle-migrator.mjs /app/migrator
# The edition's source-map step (ee/src/scripts/browser-sourcemaps.sh): it uploads the maps for its
# error tracking when its key is present, then deletes every .map either way, so none is served or
# shipped. Last on purpose: SOURCEMAP_UPLOAD_RUN is unique per CI run attempt, so only this cheap
# step reruns on a cached build (the secret is not part of the cache key). The key arrives as a
# BuildKit secret, never an ARG, ENV or layer; without it the upload is skipped.
ARG SOURCE_COMMIT=local
ARG SOURCEMAP_UPLOAD_RUN=local
ARG SOURCEMAP_PROJECT_IDS=
RUN --mount=type=secret,id=sourcemap_upload_key,env=SOURCEMAP_UPLOAD_KEY \
  echo "browser sourcemaps for commit ${SOURCE_COMMIT} run ${SOURCEMAP_UPLOAD_RUN}" \
  && bash ee/src/scripts/browser-sourcemaps.sh web/.next/static web/.next/standalone

# --- runtime base: minimal Node, no toolchain -----------------------------
FROM node:24-trixie-slim AS runtime
WORKDIR /app
# The app runs `node` only. The bundled npm and corepack carry their own copies of undici and
# brace-expansion, so the image drops them (base/deps/demo keep them to build and seed).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
  /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
RUN groupadd --system --gid 1001 ratel \
  && useradd --system --uid 1001 --gid ratel ratel
# Apache-2.0 section 4: each copy of the image carries the licence and the NOTICE (with its
# third-party attributions). Owned by root, so the runtime user can read them and not change them.
COPY LICENSE NOTICE ./
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
EXPOSE 3000
# Readiness: GET /api/health answers 200 once the composition has booted.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# --- final targets --------------------------------------------------------
FROM runtime AS oss
COPY --from=build-oss --chown=ratel:ratel /app/web/.next/standalone ./
COPY --from=build-oss --chown=ratel:ratel /app/web/.next/static ./web/.next/static
COPY --from=build-oss --chown=ratel:ratel /app/web/public ./web/public
# The Kafka client (ADR-0031) loads from this image's own files,
# with no node_modules above /app, as the server loads it; else the build fails. The script is
# mounted, not copied, so the image does not keep it.
RUN --mount=type=bind,from=build-oss,source=/app/web/scripts/check-kafka-client.mjs,target=/tmp/check-kafka-client.mjs \
  node /tmp/check-kafka-client.mjs /app/web
# The Slack chart of an alert draws from this image's own files too: the resvg addon and the Geist
# fonts of @ratel/brand.
RUN --mount=type=bind,from=build-oss,source=/app/web/scripts/check-chart-renderer.mjs,target=/tmp/check-chart-renderer.mjs \
  node /tmp/check-chart-renderer.mjs /app/web
ENV RATEL_COMPOSITION=oss
# A deployment, not a laptop: public default secrets stop the start unless
# RATEL_INSECURE_DEFAULTS=1 (lib/platform/deployment-config.ts). BASE_URL is the public origin.
# The cloud target leaves APP_ENV to its deployment.
ENV APP_ENV=production
USER ratel
# Node gives each address of a host 250 ms to connect, and a slow network then fails with ETIMEDOUT.
# Here and not in NODE_OPTIONS, which a deployment sets for its heap.
CMD ["node", "--network-family-autoselection-attempt-timeout=2000", "web/server.js"]

FROM runtime AS cloud
COPY --from=build-cloud --chown=ratel:ratel /app/web/.next/standalone ./
COPY --from=build-cloud --chown=ratel:ratel /app/web/.next/static ./web/.next/static
COPY --from=build-cloud --chown=ratel:ratel /app/web/public ./web/public
COPY --from=build-cloud --chown=ratel:ratel /app/migrator ./migrator
# The Kafka client (ADR-0031) loads from this image's own files,
# with no node_modules above /app, as the server loads it; else the build fails. The script is
# mounted, not copied, so the image does not keep it.
RUN --mount=type=bind,from=build-cloud,source=/app/web/scripts/check-kafka-client.mjs,target=/tmp/check-kafka-client.mjs \
  node /tmp/check-kafka-client.mjs /app/web
# The Slack chart of an alert draws from this image's own files too: the resvg addon and the Geist
# fonts of @ratel/brand.
RUN --mount=type=bind,from=build-cloud,source=/app/web/scripts/check-chart-renderer.mjs,target=/tmp/check-chart-renderer.mjs \
  node /tmp/check-chart-renderer.mjs /app/web
ENV RATEL_COMPOSITION=cloud
USER ratel
# The connect limit: see the oss target.
CMD ["node", "--network-family-autoselection-attempt-timeout=2000", "web/server.js"]

# --- evals: Ratel's own MCP server for its evals (scripts/mcp-eval-image/) --
# One container with its databases and synthetic data, because an eval runs one container with no
# network. The page of the server in Ratel chooses the stage `evals` by itself. No release
# publishes it.
FROM base AS evals-base
RUN apt-get update && apt-get install -y --no-install-recommends postgresql libfaketime \
  && rm -rf /var/lib/apt/lists/*
COPY --from=clickhouse/clickhouse-server:25.8 /usr/bin/clickhouse /usr/bin/clickhouse
RUN mkdir /data && chown node:node /data

# The build of build-oss with no type check and no source maps, which need the most memory and time.
# Ratel builds this image in a VM and gives no build argument, so the stage sets both by itself. CI
# checks the types of the same source.
FROM source AS build-evals
ENV RATEL_COMPOSITION=oss
RUN rm -rf "web/src/app/(ee)"
RUN SKIP_TYPECHECK=1 SKIP_SOURCE_MAPS=1 pnpm --filter @ratel/platform build
# As in build-oss: the MCP Apps views and the RQL parser must be in the standalone output.
RUN ls web/.next/standalone/web/.next/server/assets/views.*.json
RUN node web/scripts/check-rql-parser.mjs web/.next/standalone/web

# The source is mounted, not copied: it is more than 1 GB with its node_modules.
FROM evals-base AS evals-seed
WORKDIR /app/web
USER node
# The time of the data (an ISO time), and the number of turns (optional). See seed.sh. The default time
# is fixed: Ratel builds `evals` with no build argument, and the expected answers of its evals have dates.
ARG EVAL_NOW=2026-12-29T10:15:00Z
ARG SEED_TURNS=
RUN --mount=type=bind,from=source,source=/app,target=/app scripts/mcp-eval-image/seed.sh

FROM evals-base AS evals
COPY LICENSE NOTICE ./
COPY --from=build-evals /app/web/.next/standalone ./standalone
COPY web/scripts/mcp-eval-image web/scripts/mcp-eval-image
COPY --from=evals-seed --chown=node:node /data /data
USER node
ENV PORT=3000
EXPOSE 3000
CMD ["/app/web/scripts/mcp-eval-image/serve.sh"]

# --- evals-agent: the project agent for its evals (web/sandbox/project-agent/) --
# The databases of `evals`, with the agent in place of the server. Its build sets its own EVAL_NOW.
# No release publishes it.
FROM source AS evals-agent-bundle
RUN node web/sandbox/project-agent/bundle.mjs /app/agent

FROM evals-base AS evals-agent
COPY LICENSE NOTICE ./
COPY web/scripts/mcp-eval-image web/scripts/mcp-eval-image
COPY --from=evals-seed --chown=node:node /data /data
COPY --from=evals-agent-bundle /app/agent agent
COPY web/sandbox/project-agent/start.sh agent/start.sh
WORKDIR /app/agent
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["./start.sh"]
CMD []

# One-shot demo data: the source tree with its dev tools, so the runtime targets stay without them.
FROM source AS demo
# As in runtime: the licence and the NOTICE at /app.
COPY LICENSE NOTICE ./
ENV NODE_ENV=production
ENV RATEL_COMPOSITION=oss
WORKDIR /app/web
USER node
