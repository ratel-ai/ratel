import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// The edition folder (ADR-0022): RATEL_EDITION_DIR, absolute or relative to web/. With the variable
// unset it is the legacy folder ee/src, which the open-source build never reads.
const webDir = process.cwd();
const repoRoot = path.join(webDir, "..");
const editionDir = path.resolve(webDir, process.env.RATEL_EDITION_DIR || "../ee/src");
// The edition's adapters are reached through one build-time alias. It resolves to the edition's
// composition only when the Cloud edition is built.
const eeCompositionTarget =
  process.env.RATEL_COMPOSITION === "cloud"
    ? fromWeb(path.join(editionDir, "src", "composition.ts"))
    : "./src/lib/composition/ee-absent.ts";
// Turbopack reads no file above its root, and the trace copies none: the root holds this
// repository and the edition folder. Unset, it is this repository, as before.
const buildRoot = process.env.RATEL_EDITION_DIR ? commonFolder(repoRoot, editionDir) : repoRoot;
// An edition named by the variable may bring its own TypeScript project, which extends
// web/tsconfig.json and adds its files and aliases. Next reads the path from web/.
const editionTsconfig = path.join(editionDir, "tsconfig.json");
const tsconfigPath =
  process.env.RATEL_EDITION_DIR && existsSync(editionTsconfig)
    ? fromWeb(editionTsconfig)
    : undefined;
const skipSourceMaps = process.env.SKIP_SOURCE_MAPS === "1";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // No `X-Powered-By: Next.js`.
  poweredByHeader: false,
  // Cache Components: a page renders its static shell at build and streams what reads the request
  // or the database behind <Suspense>. Routes not converted yet export `instant = false`.
  cacheComponents: true,
  // Partial Prefetching stays off: it renders every request a second time and puts that copy in the
  // page's HTML (17-29 kB a page). Links still prefetch each route's static shell without it.
  partialPrefetching: false,
  // `next dev` would write web/AGENTS.md (Next 16.3+); the repo's AGENTS.md is the source.
  agentRules: false,
  // `next dev` would print each server action's arguments, secrets (a webhook URL) included.
  // It would also print the query of each request, and Slack's callback carries a one-time code.
  logging: {
    serverFunctions: false,
    incomingRequests: { ignore: [/^\/api\/integrations\/slack\//] },
  },
  // Telemetry paths end in a slash (/ingest/flags/); without this Next answers them with a 308
  // before the Cloud proxy sees them.
  skipTrailingSlashRedirect: true,
  // RC-526: version skew. The image build sets NEXT_DEPLOYMENT_ID to the image tag (the
  // deploy workflow), so a tab from an older deploy does a hard reload on its next navigation
  // instead of calling server actions the new server does not know (lib/console/stale-build.ts
  // covers calls made before that, and failed chunk loads, with one guarded reload). Unset in
  // local dev and plain local builds. The image build can also pass the BuildKit secret
  // `server_actions_key` (web/Dockerfile): one NEXT_SERVER_ACTIONS_ENCRYPTION_KEY for all builds
  // keeps the server action ids, and so the client chunks, the same for the same source.
  deploymentId: process.env.NEXT_DEPLOYMENT_ID || undefined,
  // Browser source maps, for an edition's error tracking only: the image's cloud build sets
  // BROWSER_SOURCEMAPS=1, and its last builder step hands the maps to the edition and then deletes
  // them (web/Dockerfile), so they are never served. Plain builds emit none.
  productionBrowserSourceMaps: process.env.BROWSER_SOURCEMAPS === "1",
  // SKIP_SOURCE_MAPS=1 (the stage `build-evals` of web/Dockerfile) makes no source map at all, so the
  // build needs less memory and time. The traces of an error then name the built files.
  enablePrerenderSourceMaps: !skipSourceMaps,
  transpilePackages: ["@ratel/brand", "@ratel/design-system"],
  // Next 16.3 type-checks the whole tsconfig project with `tsc`, tests included; the image has no
  // repo scripts/ for them. Keep the compiler-API checker; `pnpm typecheck` covers the tests.
  // Keep the default `proxyClientMaxBodySize` (10 MB): with a proxy (an edition's web/src/proxy.ts),
  // Next holds that much of each request body in memory before any route checks a key. A bundle
  // upload to `PUT /api/v1/sandboxes/versions/[id]/bundle` must not go through the proxy.
  // BUILD_CACHE=0 (web/Dockerfile) writes no Turbopack cache: a layer never gives it to a later build.
  // `agentUpgrade: false`: from 16.5 `next dev` would write an upgrade block to web/AGENTS.md, and
  // `next dev` and `next build` could stop on an upgrade reminder when an agent runs them.
  experimental: {
    agentUpgrade: false,
    useTypeScriptCli: false,
    turbopackFileSystemCacheForBuild: process.env.BUILD_CACHE !== "0",
    ...(skipSourceMaps
      ? { turbopackSourceMaps: false, turbopackInputSourceMaps: false, serverSourceMaps: false }
      : {}),
  },
  // The perf scripts' builds (web/scripts/perf, RATEL_PERF_BUILD=1) skip the type check: on a
  // busy machine it is most of a build, and `pnpm typecheck` and CI check the same code. So do image
  // builds with the build argument SKIP_TYPECHECK=1 (web/Dockerfile). Every other build checks types.
  typescript: {
    tsconfigPath,
    ignoreBuildErrors: process.env.RATEL_PERF_BUILD === "1" || process.env.SKIP_TYPECHECK === "1",
  },
  // A self-contained server bundle for the image: `node web/server.js`, no pnpm at runtime.
  // The tracing root is the monorepo root so the workspace packages and the native
  // `@ratel-ai/sdk` addon are copied into .next/standalone. With an edition folder outside this
  // repository the root is higher, and server.js sits at the path of web/ from that root.
  output: "standalone",
  outputFileTracingRoot: buildRoot,
  // The MCP Apps views (the @ratel/mcp-apps package, built before Next) are read from disk by
  // lib/mcp/apps/load.ts through the package's VIEWS_PATH. Turbopack copies that file into
  // .next/server/assets (it is a `new URL(..., import.meta.url)`); the include keeps it in the
  // standalone output for a build that does not bundle the package.
  // `@confluentinc/kafka-javascript` (the Kafka client, ADR-0031) loads its librdkafka
  // addon through `bindings`, which the trace does not follow. On Linux the addon is one file with
  // librdkafka linked in (it needs only glibc and libstdc++). The package sits at the root with the
  // image's hoisted install, and under .pnpm with the workspace's own; scripts/check-kafka-client.mjs
  // proves the standalone output loads it.
  // The Slack chart of an alert (lib/views/alerts/chart.ts) draws its text with the Geist files of
  // @ratel/brand, read from disk by path: a server image has no system fonts.
  outputFileTracingIncludes: {
    "/api/mcp": ["../mcp-apps/dist/views.json"],
    "/api/**": [
      "../packages/brand/assets/fonts/Geist-Regular.ttf",
      "../packages/brand/assets/fonts/Geist-SemiBold.ttf",
      // SIL OFL 1.1: each copy of the fonts carries their licence.
      "../packages/brand/assets/fonts/OFL.txt",
      "../node_modules/@confluentinc/kafka-javascript/build/Release/*.node",
      "../node_modules/.pnpm/@confluentinc+kafka-javascript@*/node_modules/@confluentinc/kafka-javascript/build/Release/*.node",
    ],
  },
  turbopack: {
    root: buildRoot,
    resolveAlias: {
      "#ee-composition": eeCompositionTarget,
      // The settings (src/config.ts) read files: a browser bundle gets the defaults instead
      // (src/config-defaults.ts), as it read an empty environment before.
      "@/config": { browser: "./src/config-defaults.ts" },
    },
  },
  // The public SDK paths (ADR-0007): the SDK posts traces and lifecycle logs, pulls the
  // catalog, and syncs the intent graph under /v1 and /v2; the handlers live under /api.
  async rewrites() {
    return [
      { source: "/v1/traces", destination: "/api/v1/traces" },
      { source: "/v1/logs", destination: "/api/v1/logs" },
      { source: "/v1/catalog", destination: "/api/v1/catalog" },
      { source: "/v1/runtime-catalog/overrides", destination: "/api/v1/runtime-catalog/overrides" },
      { source: "/v1/intent-graph", destination: "/api/v1/intent-graph" },
      { source: "/v2/catalog", destination: "/api/v2/catalog" },
      { source: "/v1/agent-config", destination: "/api/v1/agent-config" },
    ];
  },
  // Every matching rule applies, and the last value of a header wins. The CSP has no script-src: it
  // stops framing, a foreign <base> and plugins, not an injected script. HSTS is not here: whoever
  // terminates TLS decides it for the host.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
          },
        ],
      },
      // Shared Agent health pages are bearer links: keep them out of indexes, referers and caches too.
      {
        source: "/share/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
    ];
  },
  // `@ratel-ai/sdk` and `@resvg/resvg-js` (the Slack chart of an alert) load a native addon through
  // a platform-specific optional dependency, and the
  // OpenTelemetry instrumentations patch pg and pino through Node's module loader: neither can be
  // bundled into the server chunks. `@confluentinc/kafka-javascript` loads its librdkafka addon through
  // `bindings` (ADR-0031). The RQL compiler loads `pgsql-ast-parser` in a worker thread
  // (synthesis/rql/adapters/parse-worker.ts), so the package stays a file of node_modules. The OTel API packages stay bundleable so their globals are
  // shared with Next's own spans.
  serverExternalPackages: [
    "@ratel-ai/sdk",
    "@ratel-ai/sdk-darwin-arm64",
    "@ratel-ai/sdk-darwin-x64",
    "@ratel-ai/sdk-linux-arm64-gnu",
    "@ratel-ai/sdk-linux-x64-gnu",
    "@ratel-ai/sdk-win32-x64-msvc",
    "@resvg/resvg-js",
    "@resvg/resvg-js-darwin-arm64",
    "@resvg/resvg-js-darwin-x64",
    "@resvg/resvg-js-linux-arm64-gnu",
    "@resvg/resvg-js-linux-x64-gnu",
    "aws-msk-iam-sasl-signer-js",
    "pgsql-ast-parser",
    "@confluentinc/kafka-javascript",
    "@clickhouse/client",
    "@opentelemetry/context-async-hooks",
    "@opentelemetry/core",
    "@opentelemetry/exporter-logs-otlp-http",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/instrumentation",
    "@opentelemetry/instrumentation-pg",
    "@opentelemetry/instrumentation-pino",
    "@opentelemetry/instrumentation-undici",
    "@opentelemetry/resources",
    "@opentelemetry/sdk-logs",
    "@opentelemetry/sdk-trace-base",
    "@opentelemetry/sdk-trace-node",
    "@opentelemetry/semantic-conventions",
    "pino",
  ],
};

export default nextConfig;

/** A path as Next wants it in this file: relative to web/, with forward slashes. */
function fromWeb(file: string): string {
  const relative = path.relative(webDir, file).split(path.sep).join("/");
  return relative.startsWith(".") ? relative : `./${relative}`;
}

/** The deepest folder that holds both. */
function commonFolder(a: string, b: string): string {
  const [left, right] = [a, b].map((folder) => path.resolve(folder).split(path.sep));
  const shared = left.findIndex((part, i) => part !== right[i]);
  return (shared === -1 ? left : left.slice(0, shared)).join(path.sep) || path.sep;
}
