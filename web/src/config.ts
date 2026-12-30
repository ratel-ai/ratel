/**
 * Every setting and feature flag of the app, read in one place (zfig over zod). A setting comes
 * from the environment, from a JSON config file, or from both: `CONFIG_PATH` names the file, whose
 * shape is the nested keys below (`{ "database": { "url": "..." }, "flags": { "evals": true } }`).
 * Precedence: env > file > default. A blank env value reads as unset. An invalid value fails with
 * a `ConfigError` that names the key and its env variable; a `CONFIG_PATH` that names no file fails
 * too. Defaults live in `config-defaults.ts`, which is also the browser's config.
 *
 * Modules read `getConfig()`, never `process.env`, for anything defined here. The exceptions, read
 * where they are used because a framework, a build tool or a third-party SDK owns them:
 * - `NODE_ENV`, `NEXT_RUNTIME` and the other `NEXT_*` variables Next reads;
 * - `next.config.ts` at build time: `RATEL_COMPOSITION` (the `#ee-composition` alias),
 *   `NEXT_DEPLOYMENT_ID`, `BROWSER_SOURCEMAPS`;
 * - variables a third-party SDK reads itself; where the code checks one it reads what the SDK
 *   reads: `PGHOST`/`PGHOSTADDR` (pg, `console/seed/local-database.ts`);
 * - `CONFIG_PATH`, which zfig reads.
 */
import { ConfigError, field, type InferSchema, resolve, schema } from "zfig";
import { z } from "zod";
import { CONFIG_DEFAULTS as D } from "@/config-defaults";
import type { CoreFlag } from "@/lib/contracts/feature-flags";
import { SANDBOX_HARD_LIMITS as HARD } from "@/lib/contracts/usage-limits";
import { featureVariable, MODEL_FEATURES } from "@/lib/readings/models/features";
import { MAX_PLACES } from "@/lib/views/sandboxes/domain/places";

type Env = Readonly<Record<string, string | undefined>>;
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

export type Config = InferSchema<typeof CONFIG_SCHEMA>;
export type ConfigOverride = DeepPartial<Config>;
export type ResolveConfigOptions = {
  /** The environment to read; none by default. `CONFIG_PATH` in it names the file. */
  env?: Env;
  /** The config file; `env.CONFIG_PATH` otherwise. */
  configPath?: string;
  /** Values over every source, for tests. */
  override?: ConfigOverride;
};

export { ConfigError };

/** Terraform seeds every human-supplied secret with this until an operator sets it. */
const SECRET_PLACEHOLDER = "REPLACE_ME";
const FLAG_VALUES = 'expected "true", "1", "false" or "0" (any case)';

/** A number above 0. */
const positive = z.number().finite().positive();
/** An integer above 0; a fraction is floored, as the code that read it floored it. */
const positiveCount = positive.transform(Math.floor);
/** A share in (0, 1]. */
const share = positive.max(1);
/** `vendor=share` pairs, comma-separated (`levanto=0.8,openai=0.8`): a share in (0, 1] per name. */
const vendorShares = z.string().transform((value, ctx) => {
  const pairs: Record<string, number> = {};
  for (const part of value.split(",")) {
    const match = /^\s*([a-z][a-z0-9_-]*)\s*=\s*([0-9.]+)\s*$/i.exec(part);
    const amount = match ? Number(match[2]) : Number.NaN;
    if (!match || !(amount > 0 && amount <= 1)) {
      ctx.addIssue({
        code: "custom",
        message: `expected vendor=share pairs with a share in (0, 1], such as levanto=0.8; got "${part.trim()}"`,
      });
      return z.NEVER;
    }
    pairs[match[1].toLowerCase()] = amount;
  }
  return pairs;
});
/** A ratio in [0, 1]. */
const unit = z.number().min(0).max(1);
const nonNegative = z.number().finite().min(0);
/** A whole number of 0 or more; 0 usually turns the thing off. */
const nonNegativeInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positiveInt = nonNegativeInt.min(1);
/** On only for `1`, as the code that read it decided. */
const one = z.preprocess(
  (value) => (typeof value === "string" ? value.trim() === "1" : value),
  z.boolean(),
);
const flagValue = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
    return value;
  },
  z.boolean({ error: FLAG_VALUES }),
);
/** A whole number of 0 or more, lowered to `max`. */
const atMost = (max: number) => nonNegativeInt.transform((value) => Math.min(value, max));
const trimmed = z.string().trim();
const configured = trimmed.transform((value) => (value === SECRET_PLACEHOLDER ? undefined : value));
/** A comma-separated list of email addresses or domains, lower case (a leading `@` is dropped). */
const emailList = trimmed.transform((value) =>
  value
    .split(",")
    .map((item) => item.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean),
);
/**
 * A key sent in an HTTP header: printable ASCII only. A placeholder such as `sk-ant-…` would
 * otherwise load and fail at the first call with "Cannot convert argument to a ByteString".
 */
const headerKey = configured.refine(
  (value) => value === undefined || /^[\x20-\x7e]+$/.test(value),
  {
    error:
      "has a character an HTTP header cannot carry (non-ASCII, such as the … of a placeholder): set the real key or remove the line",
  },
);

/** The env variable of each core flag; its file key is `flags.<key>`. */
const FLAG_ENV = {
  /** Adaptive ranking's catalog drift: a tool is gone only when a published catalog dropped it and it went unused. */
  rankingCatalogDrift: "FF_RANKING_CATALOG_DRIFT",
  /** MCP Apps: the MCP server lists `show`, which draws Ratel figures as an interactive `ui://` card, for hosts that show views. */
  mcpApps: "FF_MCP_APPS",
  /** PII Redaction (ADR-0024): a Privacy tab in a project's Settings, and masking of personal data before it is stored. */
  piiRedaction: "FF_PII_REDACTION",
  /** Sentiment analysis: its page under Traces, task completion on Agent health, and the outcome reading. */
  sentimentAnalysis: "FF_SENTIMENT_ANALYSIS",
  /** Ratel sandboxes and the evals that run on them. Needs a VM service (`SANDBOX_PROVIDER`). */
  evals: "FF_EVALS",
  /** Hallucination detection: the Hallucinations page under Agent health and the hallucination rate. */
  hallucinationDetection: "FF_HALLUCINATION_DETECTION",
  /** Session issues: what goes wrong inside sessions, read from stored traces by rules, with fixes that have proof in the traces. */
  sessionIssues: "FF_SESSION_ISSUES",
  /** A model supports the session issues; its cause shows only after a check on the traces. Needs `sessionIssues` and a model. */
  sessionIssueModel: "FF_SESSION_ISSUE_MODEL",
  /** One failed-run rule for `list_traces`, `get_run_stats`, the Runs page and Agent health. */
  unifiedRunStatus: "FF_UNIFIED_RUN_STATUS",
  /** `ratel connect`: a coding agent gets a project's ingest key without the key passing through the model. */
  agentConnect: "FF_AGENT_CONNECT",
  /** A fix that needs a person opens one request, with one card linked to the fix. */
  fixRequests: "FF_FIX_REQUESTS",
  /** The agent investigates each alert that fires, and writes its finding on the incident and in the alert's Slack thread. */
  alertInvestigation: "FF_ALERT_INVESTIGATION",
} as const satisfies Record<CoreFlag, string>;

/** Detector floors that are shares in (0, 1]; every other floor is a number above 0. */
const SHARE_FLOORS: ReadonlySet<string> = new Set([
  "first_try_miss.minLow",
  "buried_tool.minLow",
  "magnet.minTop3Low",
  "magnet.maxHigh",
  "sequence_chain.minConditional",
  "sequence_chain.dependencyShare",
  "sequence_chain.workflowViaSearch",
  "sequence_chain.alwaysShare",
  "sibling_confusion.minCoHitShare",
  "sibling_confusion.minSplit",
  "error_loop.minLow",
  "no_follow_through.minLow",
  "abandoned_search.minLow",
  "padding_share.minJunkLow",
  "unstable_intent.maxTopShare",
  "repeat_invoke.minLow",
  "fragmented_intents.minLow",
  "tool_switch.minShare",
  "empty_result.minShare",
  "empty_result.minLow",
  "long_turn.minShare",
  "identical_retry.minShare",
  "wait_heavy.minShare",
  "token_heavy.topShare",
  "token_heavy.minTokenShare",
  "system_turn_failing.minLow",
  "agent_failing.minLow",
  "workflow_failing.maxCompletion",
  "workflow_failing.minFailureLow",
  "workflow_fixed_chain.minOrderStability",
  "self_correcting.minLow",
  "release_failing.minLow",
  "caller_misuse.minLow",
  "tool_mostly_failing.minLow",
  "gave_up_after_failure.minLow",
  "telemetry_gap.minShare",
]);

/**
 * The schema. `docs/settings.md` is generated from it and from the comments here
 * (`pnpm settings:generate`); `config-reference.test.ts` fails when they differ.
 */
export const CONFIG_SCHEMA = schema({
  app: {
    /** The edition this process composes (`lib/composition/ports.ts`). */
    composition: setting("RATEL_COMPOSITION", trimmed, D.app.composition),
    /** The product's name in page titles, link previews and the Slack app manifest. */
    name: setting("APP_NAME", trimmed, D.app.name),
    /** The origin snippets start from (`lib/platform/app-config.ts`). */
    baseUrl: setting("BASE_URL", trimmed, D.app.baseUrl),
    /**
     * The canonical public origin (`lib/platform/public-url.ts`); required outside a local
     * environment, except in the open-source edition, where `baseUrl` stands in.
     */
    publicUrl: optional("APP_PUBLIC_URL", trimmed),
    /**
     * `development`, `local` or `test` is a local environment: public default secrets and stand-in
     * models are allowed there. Any other value (`production`, `staging`) is deployed.
     */
    environment: setting("APP_ENV", trimmed, D.app.environment),
    /**
     * `1` lets a deployed open-source install start on the public default secrets (the hash salt,
     * the database password), with a banner in the log (`lib/platform/deployment-config.ts`).
     */
    insecureDefaults: setting("RATEL_INSECURE_DEFAULTS", one, D.app.insecureDefaults),
    /** The organization's name in the open-source edition, read at every start. */
    organizationName: optional("RATEL_ORG_NAME", trimmed),
    /**
     * What this process does: `all` everything; `api` the console and API without background jobs;
     * `worker` the background jobs; `ingest` the ingest routes only; `persist` the ingest queue's
     * writer only.
     */
    role: setting(
      "APP_ROLE",
      z.preprocess(lower, z.enum(["all", "api", "worker", "ingest", "persist"])),
      D.app.role,
    ),
  },
  /**
   * Open-source edition only: every flag the flag table of docs/console.md marks experimental on. Never the
   * opt-in one (`evals`); a flag's own value comes first.
   */
  experimentalFeatures: setting("RATEL_EXPERIMENTAL_FEATURES", flagValue, D.experimentalFeatures),
  /**
   * Each core flag: `true` or `false` forces it. Unset, the edition decides (its `featureFlags`
   * port); without one, the open-source default (docs/console.md, "Features and flags"), else off.
   */
  flags: Object.fromEntries(
    Object.entries(FLAG_ENV).map(([key, env]) => [key, optional(env, flagValue)]),
  ) as { [K in CoreFlag]: ReturnType<typeof optional<typeof flagValue>> },
  database: {
    /** The Postgres connection URL. Docker Compose sets it for its own database. */
    url: optional("DATABASE_URL", trimmed, { sensitive: true }),
    /** `disable` turns TLS off; unset, TLS except for a localhost URL. */
    ssl: optional("DATABASE_SSL", trimmed),
    /** Connections of each process's pool. */
    poolMax: setting("DATABASE_POOL_MAX", positiveInt, D.database.poolMax),
    /** How long a new connection may take. */
    connectTimeoutMs: setting(
      "DATABASE_CONNECT_TIMEOUT_MS",
      nonNegativeInt,
      D.database.connectTimeoutMs,
    ),
    /** How long the pool keeps a connection that nothing uses. 0 keeps it for ever. */
    idleTimeoutMs: setting("DATABASE_IDLE_TIMEOUT_MS", nonNegativeInt, D.database.idleTimeoutMs),
    /** How long one query may wait for its answer, on the client side. */
    queryTimeoutMs: setting("DATABASE_QUERY_TIMEOUT_MS", nonNegativeInt, D.database.queryTimeoutMs),
    /** The statement timeout of a page's reads. 0 turns the timeout off. */
    readTimeoutMs: setting("DATABASE_READ_TIMEOUT_MS", nonNegativeInt, D.database.readTimeoutMs),
    /** The statement timeout of a page's optional reads, which the page shows without when they are slow. */
    supplementaryReadTimeoutMs: setting(
      "DATABASE_SUPPLEMENTARY_READ_TIMEOUT_MS",
      nonNegativeInt,
      D.database.supplementaryReadTimeoutMs,
    ),
    /** Unset: on for the open-source edition, off for the others. */
    migrateOnBoot: optional("DATABASE_MIGRATE_ON_BOOT", flagValue),
    /** Where the migrations are; the image sets it. */
    migrationsDir: optional("MIGRATIONS_DIR", trimmed),
  },
  jobs: {
    /** Unset: in process for the open-source edition, external for the others. */
    cron: optional("RATEL_CRON", z.preprocess(lower, z.enum(["inprocess", "external"]))),
    /** The bearer of `/api/cron/drain`, used only with `cron` = `external` (your own scheduler). */
    cronSecret: optional("CRON_SECRET", trimmed, { sensitive: true }),
    /** How long one drain of the job queue may run before the watchdog reports it. */
    drainTimeoutMs: setting("CRON_DRAIN_TIMEOUT_MS", nonNegativeInt, D.jobs.drainTimeoutMs),
    /** Jobs one project may have running at once. 0 turns the cap off. */
    runningPerProject: setting(
      "JOBS_RUNNING_PER_PROJECT",
      nonNegativeInt,
      D.jobs.runningPerProject,
    ),
    /** Imports run in the worker, not in the request. Set it with `APP_ROLE=api` once a worker runs. */
    importsRunInWorker: setting("IMPORTS_RUN_IN_WORKER", one, D.jobs.importsRunInWorker),
    /**
     * `1` deletes spans and logs older than `otel.spanRetentionDays` and `otel.logRetentionDays`,
     * runtime events after 30 days, rejected runtime events after 7 days, and intent-graph history
     * and idle intent clusters after 30 days; `0` keeps them all. Unset: on for a new open-source
     * install, off for one upgraded with data and in the other editions (`lib/jobs/retention.ts`).
     * Raw OTLP bodies follow `ingest.otlpRawRetentionDays` either way.
     */
    dataRetention: optional("DATA_RETENTION_ENABLED", one),
  },
  secrets: {
    /** Seals the secrets the app reads back (`lib/platform/secret-box.ts`); unset, none is stored. */
    key: optional("RATEL_SECRET_KEY", configured.pipe(z.string().min(32).optional()), {
      sensitive: true,
    }),
  },
  login: {
    /**
     * The open-source console's first admin, made at boot while the install has no account
     * (ADR-0027). Set it with `RATEL_ADMIN_PASSWORD` for a headless install; unset, the log prints
     * a one-time setup link instead. Ignored once an account exists, and by the Cloud edition.
     */
    adminEmail: optional("RATEL_ADMIN_EMAIL", trimmed),
    /**
     * The first admin's password, at least 12 characters; used only with `RATEL_ADMIN_EMAIL`, and
     * only while the install has no account. The installer generates it and prints it once.
     */
    adminPassword: optional("RATEL_ADMIN_PASSWORD", configured, { sensitive: true }),
    /**
     * `1` lets a one-time demo link (`scripts/demo-link.sh`, which `install.sh --demo` runs) sign a
     * browser in as the demo visitor, a member with no password, while every project is a demo
     * (ADR-0027). A new project that is not a demo, or `0`, ends those sessions. The installer sets
     * it for a private install with `--demo` and removes it for a public one. Ignored by the
     * Cloud edition.
     */
    demoLaunch: optional("RATEL_DEMO_LAUNCH", one),
    /**
     * An API key you choose, `rtl_` and 32 or more letters, digits, `-` or `_`, for an install with
     * no browser (a CI job, a script). The open-source boot stores its hash once, in the oldest
     * project, or in a new "Default" project; later boots find it and do nothing. Ignored by the
     * Cloud edition.
     */
    bootstrapApiKey: optional("RATEL_BOOTSTRAP_API_KEY", configured, { sensitive: true }),
    oidc: {
      /**
       * An OpenID Connect provider for the open-source console's sign-in (ADR-0027), for example
       * `https://accounts.google.com`. Set it with the client id and secret, and with the allowed
       * domains or emails. Its redirect URL is `<PUBLIC_URL or BASE_URL>/login/oidc/callback`.
       */
      issuer: optional("RATEL_OIDC_ISSUER", trimmed.pipe(cloudUrl())),
      /** The console's client id at the OIDC provider. */
      clientId: optional("RATEL_OIDC_CLIENT_ID", trimmed),
      /** The console's client secret at the OIDC provider. */
      clientSecret: optional("RATEL_OIDC_CLIENT_SECRET", configured, { sensitive: true }),
      /**
       * Email domains whose people may sign in with the provider, comma-separated (`acme.com`).
       * A new person joins as a member; the address must be verified by the provider.
       */
      allowedDomains: optional("RATEL_OIDC_ALLOWED_DOMAINS", emailList),
      /** Single email addresses that may sign in with the provider, comma-separated. */
      allowedEmails: optional("RATEL_OIDC_ALLOWED_EMAILS", emailList),
      /** The provider's name on the sign-in button. Unset: "your identity provider". */
      name: optional("RATEL_OIDC_NAME", trimmed),
    },
  },
  slack: {
    /** Where Slack's consent page and API are: another address for GovSlack. */
    url: setting("SLACK_URL", trimmed.pipe(z.url({ protocol: /^https?$/ })), D.slack.url),
  },
  ratelCloud: {
    /**
     * A Ratel Cloud API key (ADR-0015). With it, this install can run its sandboxes on the VMs of
     * Ratel Cloud (`SANDBOX_PROVIDER=ratel`). Unset, the console sends no request to Ratel Cloud.
     */
    apiKey: optional("RATEL_CLOUD_API_KEY", headerKey, { sensitive: true }),
    /** The address of Ratel Cloud: https, or http on localhost only. Only its origin is used. */
    url: setting("RATEL_CLOUD_URL", trimmed.pipe(cloudUrl()), D.ratelCloud.url),
  },
  github: {
    /**
     * The secret GitHub signs each webhook delivery with (linked repositories). Unset, the
     * webhook route answers 404: nothing from GitHub is read.
     */
    webhookSecret: optional("GITHUB_WEBHOOK_SECRET", configured, { sensitive: true }),
    /**
     * The Ratel GitHub App's id. With `privateKey`, Ratel mints installation tokens to read a
     * linked repository (`lib/views/repositories/github`). Unset, nothing calls GitHub.
     */
    appId: optional("GITHUB_APP_ID", configured),
    /** The App's URL name: the install link is `https://github.com/apps/<slug>/installations/new`. */
    appSlug: optional("GITHUB_APP_SLUG", configured),
    /** The App's private key (PEM; escaped `\n` are read as new lines). Never logged. */
    privateKey: optional("GITHUB_APP_PRIVATE_KEY", configured, { sensitive: true }),
    /**
     * The App's OAuth client. After an install, GitHub sends a code that Ratel trades for the
     * person's installations, so a person links only an installation GitHub reports for them.
     * Unset, the setup refuses every installation. The secret also signs the setup `state`.
     */
    clientId: optional("GITHUB_APP_CLIENT_ID", configured),
    /** The secret of the App's OAuth client (`clientId`). */
    clientSecret: optional("GITHUB_APP_CLIENT_SECRET", configured, { sensitive: true }),
  },
  logging: {
    /** Unset: `debug` in development, else `info`. */
    level: optional("LOG_LEVEL", trimmed),
    /** The `[perf]` line of each timing span (`lib/contracts/timing-spans.ts`). Unset: on in development only. */
    perfSpans: optional("RATEL_PERF_LOG", flagValue),
  },
  otel: {
    /** `true` turns self-telemetry and server traces off. */
    sdkDisabled: setting(
      "OTEL_SDK_DISABLED",
      z.preprocess(
        (value) => (typeof value === "string" ? value.trim().toLowerCase() === "true" : value),
        z.boolean(),
      ),
      D.otel.sdkDisabled,
    ),
    /** The service name the platform's own traces and logs carry. */
    serviceName: setting("OTEL_SERVICE_NAME", trimmed, D.otel.serviceName),
    /** The root sampling ratio, clamped to [0, 1]. */
    tracesSamplerRatio: setting(
      "OTEL_TRACES_SAMPLER_ARG",
      z.number().transform((n) => Math.min(1, Math.max(0, n))),
      D.otel.tracesSamplerRatio,
    ),
    /**
     * Self-telemetry: where the platform's own traces go over OTLP/HTTP. Off unless both this and
     * `logsEndpoint` are set.
     */
    tracesEndpoint: optional("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", trimmed),
    /** The collector's credentials for `tracesEndpoint`: `key=value,key=value`. */
    tracesHeaders: optional("OTEL_EXPORTER_OTLP_TRACES_HEADERS", trimmed, { sensitive: true }),
    /** Self-telemetry: where the platform's own logs go over OTLP/HTTP. */
    logsEndpoint: optional("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", trimmed),
    /** The collector's credentials for `logsEndpoint`: `key=value,key=value`. */
    logsHeaders: optional("OTEL_EXPORTER_OTLP_LOGS_HEADERS", trimmed, { sensitive: true }),
    /** Server traces for APM (`lib/platform/otel/server-traces.ts`). */
    serverTraces: {
      /** Server traces (requests, Postgres queries, outbound calls) go to its `/v1/traces`. Off unless set. */
      endpoint: optional("OTEL_EXPORTER_OTLP_ENDPOINT", trimmed),
      /** The collector's credentials for `endpoint`: `key=value,key=value`. */
      headers: optional("OTEL_EXPORTER_OTLP_HEADERS", trimmed, { sensitive: true }),
      /** `key=value,…` over the resource of server traces, such as `service.name`. */
      resourceAttributes: optional("SERVER_TRACES_RESOURCE_ATTRIBUTES", trimmed),
    },
    /** The days of spans kept once data retention is on. Unset: 90 in the open-source edition, else 30. */
    spanRetentionDays: optional("OTEL_SPAN_RETENTION_DAYS", positiveInt),
    /** The days of logs that are kept, once `jobs.dataRetention` is on. Unset: the span retention. */
    logRetentionDays: optional("OTEL_LOG_RETENTION_DAYS", positiveInt),
  },
  /** Ratel's own model calls and MCP tool calls as telemetry. */
  selfTelemetry: {
    /** A project key: the model calls Ratel pays for go to its project, with their prompts and answers (the detection of code agents sends neither). */
    apiKey: optional("RATEL_SELF_TELEMETRY_API_KEY", headerKey, { sensitive: true }),
    /** A project key: each call to Ratel's own MCP tools goes to its project. */
    mcpApiKey: optional("RATEL_SELF_TELEMETRY_MCP_API_KEY", headerKey, { sensitive: true }),
    /** The `/v1/traces` of the Ratel deployment that receives them; no default destination. */
    endpoint: optional("RATEL_SELF_TELEMETRY_ENDPOINT", configured),
    /** The project those calls write to, whose own analysis is not exported. */
    projectId: optional("RATEL_SELF_TELEMETRY_PROJECT_ID", configured),
  },
  /** Where telemetry is stored besides Postgres (ADR-0025). */
  telemetry: {
    /**
     * The ClickHouse server of the telemetry tables. Required: a server does not start without
     * `url`. The process that migrates Postgres also migrates ClickHouse at boot
     * (`lib/platform/clickhouse/migrate.ts`).
     */
    clickhouse: {
      /** The HTTP interface, e.g. `http://localhost:8123`. Required at start. */
      url: optional("CLICKHOUSE_URL", trimmed, { sensitive: true }),
      /** The user the app writes and reads as. */
      user: optional("CLICKHOUSE_USER", trimmed),
      /** That user's password. */
      password: optional("CLICKHOUSE_PASSWORD", configured, { sensitive: true }),
      /** The database of the telemetry tables. */
      database: setting("CLICKHOUSE_DATABASE", trimmed, D.telemetry.clickhouse.database),
      /** Set: the tables are `Replicated*` and created `ON CLUSTER` this cluster. */
      cluster: optional("CLICKHOUSE_CLUSTER", trimmed),
      /** How long one request to ClickHouse may take, in milliseconds. */
      requestTimeoutMs: setting(
        "CLICKHOUSE_REQUEST_TIMEOUT_MS",
        positiveInt,
        D.telemetry.clickhouse.requestTimeoutMs,
      ),
      /**
       * The login of RQL on ClickHouse: a user that can only read the views of the database `rql`,
       * one project per query (`synthesis/rql/clickhouse/access.ts`). The migration creates it with
       * this password and derives the project key from it. Unset password: every RQL query fails
       * with `rql_unavailable`.
       */
      rqlUser: setting("CLICKHOUSE_RQL_USER", trimmed, D.telemetry.clickhouse.rqlUser),
      /** The RQL user's password. RQL needs it: unset, every RQL query fails with `rql_unavailable`. */
      rqlPassword: optional("CLICKHOUSE_RQL_PASSWORD", configured, { sensitive: true }),
    },
  },
  /** Service-to-service routes (`docs/internal-api.md`). Unset: they answer 404. */
  internal: {
    /** The bearer of the internal routes. */
    secret: optional("RATEL_INTERNAL_SECRET", configured, { sensitive: true }),
  },
  ingest: {
    /**
     * What the worker stores besides this deployment's own ingest (ADR-0010). `direct`: nothing.
     * `kafka`: the topics that a gateway writes. The routes and their queue (`experimentalQueue`) do
     * not depend on it.
     */
    queue: setting(
      "INGEST_QUEUE",
      z.preprocess(lower, z.enum(["direct", "kafka"])),
      D.ingest.queue,
    ),
    /**
     * Read by the reader with `queue` = `kafka`, and by the writer with `write` on. `brokers`,
     * `security` and `region` are shared; the topics, group and dead-letter topic are the reader's.
     */
    kafka: {
      /**
       * The writer (ADR-0010): the three ingest routes publish each accepted request to Kafka
       * instead of storing it. Its own switch, never implied by `queue` = `kafka`. Needs `brokers`
       * and `writeTopic`; `true`, `1`, `false` or `0`, anything else is refused.
       */
      write: setting("INGEST_KAFKA_WRITE", flagValue, D.ingest.kafka.write),
      /** The writer's topic, for each organization that the edition does not route (`ingestTopicFor`). */
      writeTopic: optional("INGEST_KAFKA_WRITE_TOPIC", trimmed),
      /** Comma-separated `host:port`. */
      brokers: optional("INGEST_KAFKA_BROKERS", trimmed),
      /** `iam`: Amazon MSK's IAM login over TLS, with the AWS credential chain. */
      security: setting(
        "INGEST_KAFKA_SECURITY",
        z.preprocess(lower, z.enum(["plaintext", "tls", "iam"])),
        D.ingest.kafka.security,
      ),
      /** The AWS region of Amazon MSK, for `security` = `iam`. */
      region: optional("INGEST_KAFKA_REGION", trimmed),
      /** The topics that the worker consumes, comma-separated: a list, never a pattern. */
      topics: optional("INGEST_KAFKA_TOPICS", trimmed),
      /** With `{topic}` here and in `deadLetterTopic`, each topic has a group of its own. */
      groupId: setting("INGEST_KAFKA_GROUP_ID", trimmed, D.ingest.kafka.groupId),
      /** Where a record that cannot be stored goes. */
      deadLetterTopic: setting(
        "INGEST_KAFKA_DEAD_LETTER_TOPIC",
        trimmed,
        D.ingest.kafka.deadLetterTopic,
      ),
    },
    /** Ingest requests one publishable (browser) key may send per minute. */
    publishableKeyLimitPerMinute: setting(
      "RATEL_PUBLISHABLE_KEY_LIMIT_PER_MINUTE",
      positiveInt,
      D.ingest.publishableKeyLimitPerMinute,
    ),
    /** Ingest requests one address may send per minute with a publishable key. */
    publishableSourceLimitPerMinute: setting(
      "RATEL_PUBLISHABLE_SOURCE_LIMIT_PER_MINUTE",
      positiveInt,
      D.ingest.publishableSourceLimitPerMinute,
    ),
    /** Unset: the request limit times the items one request may carry. */
    publishableKeyItemsPerMinute: optional("RATEL_PUBLISHABLE_KEY_ITEMS_PER_MINUTE", positiveInt),
    /** Items (spans, log records, events) one address may send per minute; unset, as for the key. */
    publishableSourceItemsPerMinute: optional(
      "RATEL_PUBLISHABLE_SOURCE_ITEMS_PER_MINUTE",
      positiveInt,
    ),
    /** The share of accepted ingest requests logged: one in N; 0 or less turns sampling off. */
    successSampleRate: setting(
      "OBS_INGEST_SUCCESS_SAMPLE_RATE",
      z.number().int(),
      D.ingest.successSampleRate,
    ),
    /** The share of refused ingest requests logged: one in N; 0 or less turns sampling off. */
    rejectionSampleRate: setting(
      "OBS_INGEST_REJECTION_SAMPLE_RATE",
      z.number().int(),
      D.ingest.rejectionSampleRate,
    ),
    /** Stored raw OTLP bytes one project may add per UTC day; 0 stores nothing. */
    otlpRawDailyBytes: setting("OTLP_RAW_DAILY_BYTES", nonNegativeInt, D.ingest.otlpRawDailyBytes),
    /** A DB-IP Lite file (MMDB): resolves IP addresses to a country and a region. Unset, they are not. */
    geoDatabasePath: optional("GEO_DATABASE_PATH", trimmed),
    /** The days raw OTLP bodies are kept; deleted whether or not `jobs.dataRetention` is on. */
    otlpRawRetentionDays: setting(
      "OTLP_RAW_RETENTION_DAYS",
      positive,
      D.ingest.otlpRawRetentionDays,
    ),
    /** Queue accepted batches and persist them from workers (RTL-314, `lib/ingest/queue`). */
    experimentalQueue: setting("EXPERIMENTAL_INGEST_QUEUE", one, D.ingest.experimentalQueue),
    /** Batches one project may have persisting at once, across every process. 0 turns the cap off. */
    persistPerProject: setting(
      "INGEST_PERSIST_PER_PROJECT",
      nonNegativeInt,
      D.ingest.persistPerProject,
    ),
    /** Batches one process persists at once. */
    persistConcurrency: setting(
      "INGEST_PERSIST_CONCURRENCY",
      positiveInt,
      D.ingest.persistConcurrency,
    ),
    /** Tries before a batch is marked failed. */
    batchMaxAttempts: setting("INGEST_BATCH_MAX_ATTEMPTS", positiveInt, D.ingest.batchMaxAttempts),
    /**
     * Open-source edition only: the trace properties of its own a project may index (ADR-0012); 0
     * turns their indexing off. Another edition answers its own number (`contracts/entitlements.ts`).
     */
    maxIndexedPropertiesPerProject: setting(
      "MAX_INDEXED_PROPERTIES_PER_PROJECT",
      nonNegativeInt,
      D.ingest.maxIndexedPropertiesPerProject,
    ),
  },
  anthropic: {
    /** `bedrock`, or unset for the API; any other value turns Claude off. */
    backend: optional("ANTHROPIC_BACKEND", configured),
    /** The Anthropic API key. Unset, and with no other vendor, nothing is sent to a model. */
    apiKey: optional("ANTHROPIC_API_KEY", headerKey, { sensitive: true }),
    /** Comma-separated Bedrock model ids this account has not enabled. */
    bedrockModelsNotEnabled: optional("BEDROCK_MODELS_NOT_ENABLED", configured),
    /**
     * A long-term Bedrock key. The AWS SDK reads the variable itself; with `backend` `bedrock` the
     * app reads it only to refuse a Bedrock client, so the calls stay signed by the credential
     * chain (the task role). With `modelVendor.name` `bedrock` it signs the calls.
     */
    bedrockBearerToken: optional("AWS_BEARER_TOKEN_BEDROCK", headerKey, { sensitive: true }),
  },
  openai: {
    /** The OpenAI key: the decision model and the embeddings, unless another vendor is named. */
    apiKey: optional("OPENAI_API_KEY", headerKey, { sensitive: true }),
    /** Another address for OpenAI's API, used with `apiKey`. */
    baseUrl: optional("OPENAI_BASE_URL", configured),
    /** The embedding model on OpenAI; unset, `text-embedding-3-small`. */
    embeddingModel: optional("OPENAI_EMBEDDING_MODEL", configured),
    /** The decision model on OpenAI's Decisions API; unset, the vendor's default. */
    decisionsModel: optional("OPENAI_DECISIONS_MODEL", configured),
    /** The private edition's setting for its own calls; the core's is `decisions.vendor`. */
    decisionEngine: optional("DECISION_ENGINE", configured),
  },
  /** The vendor of the text and chat models (`lib/readings/models`); unset, Claude as `anthropic` says. */
  modelVendor: {
    /** A vendor's name; a name that is not one turns the models off. */
    name: optional("MODEL_PROVIDER", configured),
    /** A server's address, or another address for a hosted vendor. */
    baseUrl: optional("MODEL_BASE_URL", configured),
    /** Ahead of the vendor's own key, and the only one sent to `baseUrl`. */
    apiKey: optional("MODEL_API_KEY", headerKey, { sensitive: true }),
    /** The model of every feature, once `name` is set; unset, the vendor's own for each. */
    model: optional("MODEL", configured),
    /** The model of one feature, by its id; ahead of `model`. */
    features: Object.fromEntries(
      MODEL_FEATURES.map((row) => [row.id, optional(featureVariable(row.id), configured)]),
    ) as Record<string, ReturnType<typeof optional<typeof configured>>>,
    /** Comma-separated id prefixes of a server's models that think. */
    reasoningModels: optional("MODEL_REASONING_MODELS", configured),
    /** The most any call may ask a model to generate. */
    maxOutputTokens: optional("MODEL_MAX_OUTPUT_TOKENS", positiveInt),
    /** Model id to `{ input, output, cachedInput? }`, dollars per million tokens; JSON in the environment. */
    prices: optional("MODEL_PRICES", z.union([configured, z.record(z.string(), z.unknown())])),
  },
  /** What each vendor of `modelVendor` or `decisions` is reached with, beside `anthropic` and `openai`. */
  vendors: {
    /** The decision vendor `typesafe` (Jev). */
    typesafeApiKey: optional("TYPESAFE_API_KEY", headerKey, { sensitive: true }),
    /** The decision vendor `levanto` (Sage 2.1). */
    sageApiKey: optional("SAGE_API_KEY", headerKey, { sensitive: true }),
    /**
     * The address of `levanto`, an http or https one, for Sage in one region; unset,
     * `https://sage.levanto.ai`. `SAGE_API_KEY` is sent there. `decisions.baseUrl` is ahead of it
     * when `decisions.vendor` names `levanto`.
     */
    sageBaseUrl: optional(
      "SAGE_BASE_URL",
      configured.pipe(
        z
          .url({ protocol: /^https?$/, error: "write it as an http:// or https:// address" })
          .optional(),
      ),
    ),
    /** The decision vendor `google` (the Gemini API, not Google Cloud). */
    geminiApiKey: optional("GEMINI_API_KEY", headerKey, { sensitive: true }),
    /** The text vendor `openrouter`: one key for many vendors' models, written `vendor/model`. */
    openrouterApiKey: optional("OPENROUTER_API_KEY", headerKey, { sensitive: true }),
    /** The text vendor `vercel` (Vercel AI Gateway): one key for many vendors' models. */
    aiGatewayApiKey: optional("AI_GATEWAY_API_KEY", headerKey, { sensitive: true }),
    /** The text vendor `gcp`: the Google Cloud project, with application default credentials. */
    googleCloudProject: optional("GOOGLE_CLOUD_PROJECT", configured),
    /** `global`, `us`, `eu` or a region. */
    googleCloudLocation: optional("GOOGLE_CLOUD_LOCATION", configured),
    /** The text vendor `bedrock`: the AWS region, with the AWS credential chain. */
    awsRegion: optional("AWS_REGION", configured),
    /** `global`, `us`, `eu`, `jp` or `au`; unset, the region's own. */
    bedrockProfile: optional("BEDROCK_PROFILE", configured),
  },
  /** The vendor of the decision model (`lib/readings/decisions`); unset, OpenAI as `openai` says. */
  decisions: {
    /** A vendor's name; a name that is not one turns the decisions off. */
    vendor: optional("DECISION_PROVIDER", configured),
    /** The address of a `custom` System One server, or another address for a hosted vendor. */
    baseUrl: optional("DECISION_BASE_URL", configured),
    /** Ahead of the vendor's own key, and the only one sent to `baseUrl`. */
    apiKey: optional("DECISION_API_KEY", headerKey, { sensitive: true }),
    /** Another of the vendor's models; required for `custom`. */
    model: optional("DECISION_MODEL", configured),
    /** Below it the configured vendor's judge abstains; unset, the model's. */
    minConfidence: optional("DECISION_MIN_CONFIDENCE", share),
    /**
     * Each vendor's threshold, whichever vendor serves the call (`levanto=0.8,openai=0.8`): ahead of
     * `minConfidence`, which counts for the configured vendor only.
     */
    minConfidenceByVendor: optional("DECISION_MIN_CONFIDENCE_BY_VENDOR", vendorShares),
  },
  /** The embeddings (checked in Settings › Models); unset, OpenAI as `openai` says, else the local hash. */
  embeddings: {
    /**
     * Any server that speaks `/embeddings`: an http or https address. The OpenAI key is never sent
     * there. It needs `model`, except on `api.openai.com`.
     */
    baseUrl: optional(
      "EMBEDDING_BASE_URL",
      configured.pipe(
        z
          .url({ protocol: /^https?$/, error: "write it as an http:// or https:// address" })
          .optional(),
      ),
    ),
    /** The key of `baseUrl`, if it asks for one. */
    apiKey: optional("EMBEDDING_API_KEY", headerKey, { sensitive: true }),
    /**
     * The model: the one `baseUrl` serves (for Ollama, `nomic-embed-text`), required with it. On
     * OpenAI, unset is `text-embedding-3-small`.
     */
    model: optional("EMBEDDING_MODEL", configured),
  },
  /** Model overrides; unset, each job uses its own default. */
  models: {
    /** The Claude model of the match-quality analyst. */
    analyst: optional("ANTHROPIC_MODEL", trimmed),
    /** The Claude model that names workflows. */
    traceWorkflowLabel: optional("TRACE_WORKFLOW_LABEL_MODEL", trimmed),
    /** The Claude model that names topics. */
    topicsLabel: optional("TOPICS_LABEL_MODEL", trimmed),
    /** The Claude model that names intents. */
    intentEngineName: optional("INTENT_ENGINE_NAME_MODEL", trimmed),
    /** The agents' model for routine steps (`lib/agents/config.ts`). */
    agentCheap: optional("AGENTS_CHEAP_MODEL", trimmed),
    /** The agents' model for the steps that need judgment. */
    agentStrong: optional("AGENTS_STRONG_MODEL", trimmed),
  },
  agents: {
    /** What one agent run may spend on model calls, in USD; the run stops with a message before a step that may pass it. When Claude loses the prompt cache early, one step can pass it. */
    runBudgetUsd: setting("AGENTS_RUN_BUDGET_USD", nonNegative, D.agents.runBudgetUsd),
    /** Model steps one agent run may take. */
    runMaxSteps: setting(
      "AGENTS_RUN_MAX_STEPS",
      z.number().finite().min(1).transform(Math.floor),
      D.agents.runMaxSteps,
    ),
    /** New cards one project's agent may open per day; a finding that updates a card is free. */
    cardDailyCap: setting("AGENTS_CARD_DAILY_CAP", nonNegativeInt, D.agents.cardDailyCap),
    /** The lowest severity of a new card; a finding below it opens none. */
    cardMinSeverity: setting(
      "AGENTS_CARD_MIN_SEVERITY",
      z.enum(["info", "low", "medium", "high", "critical"]),
      D.agents.cardMinSeverity,
    ),
  },
  evalGate: {
    /** Local environments only: stand-in models instead of Claude. */
    mockModel: setting("EVAL_GATE_MOCK_MODEL", one, D.evalGate.mockModel),
    /** The Claude model that replays a run with a fix. */
    replayModel: optional("EVAL_GATE_REPLAY_MODEL", configured),
    /** The Claude model that judges a replayed run. */
    judgeModel: optional("EVAL_GATE_JUDGE_MODEL", configured),
    /** Local environments only. */
    replayModelOverride: optional("EVAL_GATE_REPLAY_MODEL_OVERRIDE", configured),
    /** The Claude model that drafts a fix: a priced `claude-sonnet-*` model. */
    draftModel: optional("EVAL_GATE_DRAFT_MODEL", trimmed),
    /** What one eval's replays may spend on model calls, in USD. */
    replayBudgetUsd: setting(
      "EVAL_GATE_REPLAY_BUDGET_USD",
      nonNegative,
      D.evalGate.replayBudgetUsd,
    ),
    /** What one eval's judged criteria may spend on model calls, in USD. */
    judgeBudgetUsd: setting("EVAL_GATE_JUDGE_BUDGET_USD", nonNegative, D.evalGate.judgeBudgetUsd),
    /** Model steps one replay may take. */
    replayMaxSteps: setting(
      "EVAL_GATE_REPLAY_MAX_STEPS",
      z.number().finite().min(1).transform(Math.floor),
      D.evalGate.replayMaxSteps,
    ),
    /** The most live task runs judged per day. */
    taskJudgeSample: setting(
      "TASK_JUDGE_SAMPLE",
      nonNegative.transform(Math.floor),
      D.evalGate.taskJudgeSample,
    ),
    /** What judging live task runs may spend per organization and day, in USD. */
    taskJudgeBudgetUsd: setting(
      "TASK_JUDGE_BUDGET_USD",
      nonNegative,
      D.evalGate.taskJudgeBudgetUsd,
    ),
  },
  matchQuality: {
    /** Local environments only. */
    mockAnalyst: setting("MATCH_QUALITY_MOCK_ANALYST", one, D.matchQuality.mockAnalyst),
    /** Capped at 30 s. */
    mockDelayMs: setting("MATCH_QUALITY_MOCK_DELAY_MS", nonNegative, D.matchQuality.mockDelayMs),
  },
  traceTurns: {
    inferredGapMs: setting("TRACE_TURNS_INFERRED_GAP_MS", positive, D.traceTurns.inferredGapMs),
    stepCap: setting("TRACE_TURNS_STEP_CAP", positiveCount, D.traceTurns.stepCap),
    durationCapMs: setting("TRACE_TURNS_DURATION_CAP_MS", positive, D.traceTurns.durationCapMs),
    idleCloseMs: setting("TRACE_TURNS_IDLE_CLOSE_MS", positive, D.traceTurns.idleCloseMs),
    gatewayDedupeMs: setting(
      "TRACE_TURNS_GATEWAY_DEDUPE_MS",
      positive,
      D.traceTurns.gatewayDedupeMs,
    ),
    pairingWindowMs: setting(
      "TRACE_TURNS_PAIRING_WINDOW_MS",
      positive,
      D.traceTurns.pairingWindowMs,
    ),
  },
  traceSignals: {
    /** The salt of every stored query hash; required outside a local environment. */
    hashSalt: optional("TRACE_SIGNALS_HASH_SALT", configured, { sensitive: true }),
    sameAskJaccard: setting("TRACE_SIGNALS_SAME_ASK_JACCARD", share, D.traceSignals.sameAskJaccard),
    askedAgainGapMs: setting(
      "TRACE_SIGNALS_ASKED_AGAIN_GAP_MS",
      positive,
      D.traceSignals.askedAgainGapMs,
    ),
    askedAgainTextJaccard: setting(
      "TRACE_SIGNALS_ASKED_AGAIN_TEXT_JACCARD",
      share,
      D.traceSignals.askedAgainTextJaccard,
    ),
    askedAgainMinWords: setting(
      "TRACE_SIGNALS_ASKED_AGAIN_MIN_WORDS",
      positiveInt,
      D.traceSignals.askedAgainMinWords,
    ),
    fanOutGapMs: setting("TRACE_SIGNALS_FAN_OUT_GAP_MS", nonNegative, D.traceSignals.fanOutGapMs),
    pairToolMinTurns: setting(
      "TRACE_SIGNALS_PAIR_TOOL_MIN_TURNS",
      positiveCount,
      D.traceSignals.pairToolMinTurns,
    ),
    maxQueryHashes: setting(
      "TRACE_SIGNALS_MAX_QUERY_HASHES",
      positiveCount,
      D.traceSignals.maxQueryHashes,
    ),
    windowDays: setting("TRACE_SIGNALS_WINDOW_DAYS", positiveCount, D.traceSignals.windowDays),
    timeBudgetMs: setting("TRACE_SIGNALS_TIME_BUDGET_MS", positive, D.traceSignals.timeBudgetMs),
    maxLinkRows: setting("TRACE_SIGNALS_MAX_LINK_ROWS", positiveCount, D.traceSignals.maxLinkRows),
    maxOtelRows: setting("TRACE_SIGNALS_MAX_OTEL_ROWS", positiveCount, D.traceSignals.maxOtelRows),
    prereqWindowMs: setting("PREREQ_WINDOW_MS", positive, D.traceSignals.prereqWindowMs),
    maxWorkflowTurns: setting(
      "TRACE_SIGNALS_MAX_WORKFLOW_TURNS",
      positiveCount,
      D.traceSignals.maxWorkflowTurns,
    ),
    minExactRuns: setting(
      "TRACE_SIGNALS_MIN_EXACT_RUNS",
      positiveCount,
      D.traceSignals.minExactRuns,
    ),
    minInferredForMix: setting(
      "TRACE_SIGNALS_MIN_INFERRED_FOR_MIX",
      positiveCount,
      D.traceSignals.minInferredForMix,
    ),
    mixedCapShare: setting("TRACE_SIGNALS_MIXED_CAP_SHARE", positive, D.traceSignals.mixedCapShare),
    /** Each detector's floors: `TRACE_SIGNALS_<KIND>_<FLOOR>`, `traceSignals.floors.<kind>.<floor>`. */
    floors: floorSettings(D.traceSignals.floors),
  },
  /** The outcome reading behind Sentiment analysis (`readings/trace-signals/outcomes`). */
  traceOutcomes: {
    /** Fresh questions per run; 0 turns the questions off. */
    maxAsks: setting(
      "TRACE_OUTCOMES_MAX_ASKS",
      nonNegative.transform(Math.floor),
      D.traceOutcomes.maxAsks,
    ),
    /** Estimated input tokens of a run's fresh questions. */
    maxAskTokens: setting(
      "TRACE_OUTCOMES_MAX_ASK_TOKENS",
      nonNegative.transform(Math.floor),
      D.traceOutcomes.maxAskTokens,
    ),
    /** `auto` lets the questions that may reason do so; anything else is off. */
    reasoning: setting(
      "TRACE_OUTCOMES_REASONING",
      z.preprocess(
        (value) =>
          typeof value === "string" && value.trim().toLowerCase() === "auto" ? "auto" : "off",
        z.enum(["off", "auto"]),
      ),
      D.traceOutcomes.reasoning,
    ),
    /** Characters of a user's message a question reads. */
    maxMessageChars: setting(
      "TRACE_OUTCOMES_MAX_MESSAGE_CHARS",
      positiveCount,
      D.traceOutcomes.maxMessageChars,
    ),
    /** Characters of an agent's reply a question reads. */
    maxReplyChars: setting(
      "TRACE_OUTCOMES_MAX_REPLY_CHARS",
      positiveCount,
      D.traceOutcomes.maxReplyChars,
    ),
    /** The longest search run that is still one need. */
    searchRunMax: setting(
      "TRACE_OUTCOMES_SEARCH_RUN_MAX",
      positive.min(1).transform(Math.floor),
      D.traceOutcomes.searchRunMax,
    ),
    /** An intent with fewer answers than this is still ranked on Sentiment analysis, its score marked as a hint. */
    minSessions: setting(
      "TRACE_SIGNALS_OUTCOMES_MIN_SESSIONS",
      positive.min(1).transform(Math.floor),
      D.traceOutcomes.minSessions,
    ),
  },
  traceWorkflows: {
    maxAsks: setting("TRACE_WORKFLOW_MAX_ASKS", positiveCount, D.traceWorkflows.maxAsks),
    /** The decide job's input-token cap; unset, `maxJudgeTokens`. */
    maxJevTokens: optional("TRACE_WORKFLOW_MAX_JEV_TOKENS", positive),
    maxJudgeTokens: setting(
      "TRACE_WORKFLOW_MAX_JUDGE_TOKENS",
      positive,
      D.traceWorkflows.maxJudgeTokens,
    ),
    maxLabels: setting("TRACE_WORKFLOW_MAX_LABELS", positiveCount, D.traceWorkflows.maxLabels),
  },
  intentEngine: {
    strong: setting("RATEL_INTENT_ENGINE_STRONG", unit, D.intentEngine.strong),
    weak: setting("RATEL_INTENT_ENGINE_WEAK", unit, D.intentEngine.weak),
    tools: setting("RATEL_INTENT_ENGINE_TOOLS", unit, D.intentEngine.tools),
    margin: setting("RATEL_INTENT_ENGINE_MARGIN", unit, D.intentEngine.margin),
    /** Clusters one run names at most; 0 turns naming off. */
    maxNames: setting(
      "INTENT_ENGINE_MAX_NAMES",
      nonNegative.transform(Math.floor),
      D.intentEngine.maxNames,
    ),
    bm25Threshold: setting("RATEL_INTENT_BM25_THRESHOLD", unit, D.intentEngine.bm25Threshold),
    bm25Margin: setting("RATEL_INTENT_BM25_MARGIN", unit, D.intentEngine.bm25Margin),
  },
  queryIntents: {
    triggerCount: setting("QUERY_INTENTS_TRIGGER_COUNT", positiveInt, D.queryIntents.triggerCount),
  },
  toolExplorer: {
    maxEdgeRows: setting("TOOL_EXPLORER_MAX_EDGE_ROWS", positiveCount, D.toolExplorer.maxEdgeRows),
    maxSetRows: setting("TOOL_EXPLORER_MAX_SET_ROWS", positiveCount, D.toolExplorer.maxSetRows),
    timeBudgetMs: setting("TOOL_EXPLORER_TIME_BUDGET_MS", positive, D.toolExplorer.timeBudgetMs),
    windowDays: setting("TOOL_EXPLORER_WINDOW_DAYS", positiveCount, D.toolExplorer.windowDays),
    minSetSupport: setting(
      "TOOL_EXPLORER_MIN_SET_SUPPORT",
      positiveCount,
      D.toolExplorer.minSetSupport,
    ),
    minSetShare: setting("TOOL_EXPLORER_MIN_SET_SHARE", share, D.toolExplorer.minSetShare),
    maxSetCandidates: setting(
      "TOOL_EXPLORER_MAX_SET_CANDIDATES",
      positiveCount,
      D.toolExplorer.maxSetCandidates,
    ),
    minIntentUnits: setting(
      "TOOL_EXPLORER_MIN_INTENT_UNITS",
      positiveCount,
      D.toolExplorer.minIntentUnits,
    ),
    intentGroupRelevance: setting(
      "TOOL_EXPLORER_INTENT_GROUP_RELEVANCE",
      share,
      D.toolExplorer.intentGroupRelevance,
    ),
    maxSessions: setting("TOOL_EXPLORER_MAX_SESSIONS", positiveCount, D.toolExplorer.maxSessions),
    maxCallsPerSession: setting(
      "TOOL_EXPLORER_MAX_CALLS_PER_SESSION",
      positiveCount,
      D.toolExplorer.maxCallsPerSession,
    ),
  },
  sandboxes: {
    /** Seals sandbox secrets: 32 random bytes in base64 (`lib/platform/sealed-secrets.ts`). */
    secretsKey: optional("SANDBOX_SECRETS_KEY", configured, { sensitive: true }),
    /**
     * The VM service: `ratel` (the VMs of Ratel Cloud, with `ratelCloud.apiKey`; refused in the
     * Cloud composition), `boat`, or `local-docker` (the local Docker daemon, for development and
     * proof only: refused in production and in the Cloud composition). Unset: `boat` when its key
     * is set, else `ratel` when the Ratel Cloud key is set.
     */
    provider: optional(
      "SANDBOX_PROVIDER",
      z.preprocess(lower, z.enum(["ratel", "boat", "local-docker"])),
    ),
    /**
     * The API key of the VM service. With none, Sandboxes shows "not configured". Make it with the
     * `evals` preset: Ratel calls `sandbox.create`, `sandbox.read`, `sandbox.delete-own`, `exec`,
     * `file.read`, `file.write`, `snapshot.read`, `snapshot.write` and `network.write`. The `ci`
     * preset lacks `network.write`, and each build fails.
     */
    boatApiKey: optional("BOAT_API_KEY", headerKey, { sensitive: true }),
    /** The base URL of the API of the VM service. */
    boatApiUrl: setting("BOAT_API_URL", trimmed, D.sandboxes.boatApiUrl),
    /** The machine size of each VM, except one that builds an image from its source (`BOAT_BUILD_VM_TYPE`). */
    boatVmType: setting(
      "BOAT_VM_TYPE",
      z.enum(["small", "default", "large", "xlarge"]),
      D.sandboxes.boatVmType,
    ),
    /**
     * The machine size of a VM that builds an image from its source (`Build on Ratel`, the image of
     * an MCP server). The VMs that run the image keep `BOAT_VM_TYPE`. Unset: `BOAT_VM_TYPE`, but
     * `default` (4 vCPU, 8 GB) in place of `small`. The disk of `large` or `xlarge` is larger, so an
     * image built there can be too large for a smaller VM that runs it.
     */
    boatBuildVmType: optional(
      "BOAT_BUILD_VM_TYPE",
      z.enum(["small", "default", "large", "xlarge"]),
    ),
    /**
     * The label of each VM this deployment starts. The sweep deletes only VMs with this label, so
     * deployments that share one VM service account do not delete the VMs of each other. Unset: a
     * hash of the public URL, else of the base URL (`sandboxDeploymentId`).
     */
    deploymentId: optional(
      "SANDBOX_DEPLOYMENT_ID",
      z
        .string()
        .trim()
        .regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    ),
    /** The address at which an instance reaches this deployment; the public URL when unset. */
    callbackUrl: optional("SANDBOX_CALLBACK_URL", trimmed),
    /** The folder of the pushed bundles; a folder of the system's temporary folder when unset. */
    bundleDir: optional("SANDBOX_BUNDLE_DIR", trimmed),
    /**
     * Each project's limits, and the VM start budgets of an organization and of the provider account.
     * A value above the hard limit counts as the hard limit.
     */
    limits: {
      /** Instances one project may run at once. */
      sandbox_concurrent_instances: setting(
        "SANDBOX_CONCURRENT_INSTANCES",
        atMost(HARD.sandbox_concurrent_instances),
        D.sandboxes.limits.sandbox_concurrent_instances,
      ),
      /** The longest run of one instance, in seconds. */
      sandbox_run_seconds: setting(
        "SANDBOX_RUN_SECONDS",
        atMost(HARD.sandbox_run_seconds),
        D.sandboxes.limits.sandbox_run_seconds,
      ),
      /** Runs one project may start per day. */
      sandbox_runs_per_day: setting(
        "SANDBOX_RUNS_PER_DAY",
        atMost(HARD.sandbox_runs_per_day),
        D.sandboxes.limits.sandbox_runs_per_day,
      ),
      /** Sandbox versions one project may push per day. */
      sandbox_versions_per_day: setting(
        "SANDBOX_VERSIONS_PER_DAY",
        atMost(HARD.sandbox_versions_per_day),
        D.sandboxes.limits.sandbox_versions_per_day,
      ),
      /** The largest pushed bundle, in bytes. */
      sandbox_bundle_bytes: setting(
        "SANDBOX_BUNDLE_BYTES",
        atMost(HARD.sandbox_bundle_bytes),
        D.sandboxes.limits.sandbox_bundle_bytes,
      ),
      /** VM starts of one project per day. */
      sandbox_vm_starts_per_day: setting(
        "SANDBOX_VM_STARTS_PER_DAY",
        atMost(HARD.sandbox_vm_starts_per_day),
        D.sandboxes.limits.sandbox_vm_starts_per_day,
      ),
      /** VM starts of all projects of one organization per day. */
      sandbox_org_vm_starts_per_day: setting(
        "SANDBOX_ORG_VM_STARTS_PER_DAY",
        atMost(HARD.sandbox_org_vm_starts_per_day),
        D.sandboxes.limits.sandbox_org_vm_starts_per_day,
      ),
      /** VM starts of this deployment per minute, on the provider account. Raise it to your account's plan. */
      sandbox_account_vm_starts_per_minute: setting(
        "SANDBOX_ACCOUNT_VM_STARTS_PER_MINUTE",
        atMost(HARD.sandbox_account_vm_starts_per_minute),
        D.sandboxes.limits.sandbox_account_vm_starts_per_minute,
      ),
      /** VM starts of this deployment per hour, on the provider account. */
      sandbox_account_vm_starts_per_hour: setting(
        "SANDBOX_ACCOUNT_VM_STARTS_PER_HOUR",
        atMost(HARD.sandbox_account_vm_starts_per_hour),
        D.sandboxes.limits.sandbox_account_vm_starts_per_hour,
      ),
      /** VM starts of this deployment per day, on the provider account. */
      sandbox_account_vm_starts_per_day: setting(
        "SANDBOX_ACCOUNT_VM_STARTS_PER_DAY",
        atMost(HARD.sandbox_account_vm_starts_per_day),
        D.sandboxes.limits.sandbox_account_vm_starts_per_day,
      ),
      /** Builds from source of all projects of one organization per day. */
      sandbox_org_source_builds_per_day: setting(
        "SANDBOX_ORG_SOURCE_BUILDS_PER_DAY",
        atMost(HARD.sandbox_org_source_builds_per_day),
        D.sandboxes.limits.sandbox_org_source_builds_per_day,
      ),
    },
    /** A run VM with no run for this time is deleted. */
    vmIdleSeconds: setting("SANDBOX_VM_IDLE_SECONDS", positiveCount, D.sandboxes.vmIdleSeconds),
    /**
     * The ready versions of each sandbox that keep their snapshots. The sweep retires each older
     * version that no eval and no run holds, and deletes its snapshot (`snapshot-sweep.ts`).
     */
    keepVersions: setting("SANDBOX_KEEP_VERSIONS", positiveCount, D.sandboxes.keepVersions),
    /**
     * The most runs that one VM takes at the same time. A VM starts with 4 places. It gets one more
     * for each run that ended, while twice as many runs like the largest one so far fit in its memory
     * and in its CPUs. So up to this many trials of a sandbox version call its model and its tools at
     * the same time. 4: the places do not grow. At most 16.
     */
    runsPerVm: setting(
      "SANDBOX_RUNS_PER_VM",
      positiveCount.transform((value) => Math.min(value, MAX_PLACES)),
      D.sandboxes.runsPerVm,
    ),
    /**
     * Lets evals of MCP servers run on `local-docker`, which applies no network policy to a VM:
     * only the gateway of each server container closes its network. For development and proof only.
     */
    mcpEvalsOnLocalDocker: setting(
      "MCP_EVALS_ON_LOCAL_DOCKER",
      flagValue,
      D.sandboxes.mcpEvalsOnLocalDocker,
    ),
  },
  topics: {
    maxTurns: setting("TOPICS_MAX_TURNS", positiveCount, D.topics.maxTurns),
    newMinTurns: setting("TOPICS_NEW_MIN_TURNS", positiveCount, D.topics.newMinTurns),
    maxJudgedAsks: setting("TOPICS_MAX_JUDGED_ASKS", positiveCount, D.topics.maxJudgedAsks),
    maxSentimentAsks: setting(
      "TOPICS_MAX_SENTIMENT_ASKS",
      positiveCount,
      D.topics.maxSentimentAsks,
    ),
    maxJudgeTokens: setting("TOPICS_MAX_JUDGE_TOKENS", positiveCount, D.topics.maxJudgeTokens),
  },
});

let memoized: Config | undefined;

/**
 * The settings from `options.env` (none by default) and the config file it or `options.configPath`
 * names. Pure: for tests and scripts. Throws a `ConfigError` on an invalid value.
 */
export function resolveConfig(options: ResolveConfigOptions = {}): Config {
  let config: Config;
  try {
    config = checked(
      resolve(CONFIG_SCHEMA, {
        env: { ...options.env },
        ...(options.configPath ? { configPath: options.configPath } : {}),
        ...(options.override ? { override: options.override } : {}),
      }),
    );
  } catch (error) {
    throw error instanceof ConfigError ? withEnvName(error) : error;
  }
  checkKafkaWriter(config.ingest.kafka);
  return config;
}

/** The writer refuses to start without somewhere to write: a request must never be accepted and lost. */
function checkKafkaWriter(kafka: Config["ingest"]["kafka"]): void {
  if (!kafka.write) return;
  const hasBrokers = kafka.brokers?.split(",").some((broker) => broker.trim()) ?? false;
  const missing = !hasBrokers
    ? (["brokers", "INGEST_KAFKA_BROKERS"] as const)
    : !kafka.writeTopic
      ? (["writeTopic", "INGEST_KAFKA_WRITE_TOPIC"] as const)
      : undefined;
  if (!missing) return;
  const [key, env] = missing;
  throw new ConfigError(
    `INGEST_KAFKA_WRITE=1 needs ${env} (or "ingest.kafka.${key}" in the config file); unset INGEST_KAFKA_WRITE to store directly.`,
    `ingest.kafka.${key}`,
    false,
  );
}

/**
 * ClickHouse is the store of the trace data and is required (ADR-0025): a server that starts
 * without `telemetry.clickhouse.url` refuses to serve. A boot check, not a rule of
 * `resolveConfig`: tests and scripts resolve settings without a server.
 */
export function checkClickHouseRequired(config: Config): void {
  if (config.telemetry.clickhouse.url) return;
  throw new ConfigError(
    'CLICKHOUSE_URL (or "telemetry.clickhouse.url" in the config file) is not set: ClickHouse is required, it stores the trace data. Start it with `docker compose up -d clickhouse` and set CLICKHOUSE_URL (for example http://localhost:8123), CLICKHOUSE_USER and CLICKHOUSE_PASSWORD.',
    "telemetry.clickhouse.url",
    false,
  );
}

/** This process's settings: `process.env` and the `CONFIG_PATH` file, read once. */
export function getConfig(): Config {
  memoized ??= resolveConfig({ env: process.env });
  return memoized;
}

/** Tests only: the next `getConfig()` reads the environment again. */
export function resetConfigForTests(): void {
  memoized = undefined;
}

/** The rules that join two settings, which a field alone cannot check. */
function checked(config: Config): Config {
  const { baseUrl, model } = config.embeddings;
  // Another server has none of OpenAI's models: the OpenAI default would fail there, call by call.
  if (baseUrl && !model && new URL(baseUrl).hostname !== "api.openai.com")
    throw new ConfigError(
      "EMBEDDING_BASE_URL is set without EMBEDDING_MODEL: name the embedding model that server serves (for Ollama, nomic-embed-text), or unset EMBEDDING_BASE_URL",
      "embeddings.model",
      false,
    );
  const oidc = config.login.oidc;
  if (oidc.issuer) {
    const missing = [
      !oidc.clientId && "RATEL_OIDC_CLIENT_ID",
      !oidc.clientSecret && "RATEL_OIDC_CLIENT_SECRET",
    ].filter(Boolean);
    if (missing.length)
      throw new ConfigError(
        `RATEL_OIDC_ISSUER is set without ${missing.join(" and ")}: set them from the console's client at the provider, or unset RATEL_OIDC_ISSUER`,
        "login.oidc",
        false,
      );
    // Without a list, everyone with an account at the provider (any Google account) would get in.
    if (!oidc.allowedDomains?.length && !oidc.allowedEmails?.length)
      throw new ConfigError(
        "RATEL_OIDC_ISSUER is set without RATEL_OIDC_ALLOWED_DOMAINS or RATEL_OIDC_ALLOWED_EMAILS: name who may sign in",
        "login.oidc",
        false,
      );
  }
  return config;
}

/** A setting with a default: a blank value reads as the default. */
function setting<T extends z.ZodType>(env: string, type: T, fallback: unknown) {
  return field({
    type: z.preprocess((value) => (isBlank(value) ? fallback : toInput(type, value)), type),
    env,
    default: fallback,
  });
}

/** A setting without a default: unset (or blank) reads as undefined. */
function optional<T extends z.ZodType>(
  env: string,
  type: T,
  options: { sensitive?: boolean } = {},
) {
  return field({
    type: z.preprocess(
      (value) => (isBlank(value) ? undefined : toInput(type, value)),
      type.optional(),
    ),
    env,
    // zfig asks for a value or a default; null stands for "unset" and reads as undefined.
    default: null,
    ...options,
  });
}

/** Every detector floor as a setting, from its default; see `SHARE_FLOORS`. */
function floorSettings<F extends Record<string, Record<string, number>>>(defaults: F) {
  return Object.fromEntries(
    Object.entries(defaults).map(([kind, floors]) => [
      kind,
      Object.fromEntries(
        Object.entries(floors).map(([name, fallback]) => [
          name,
          setting(
            `TRACE_SIGNALS_${kind.toUpperCase()}_${snakeCase(name)}`,
            SHARE_FLOORS.has(`${kind}.${name}`) ? share : positive,
            fallback,
          ),
        ]),
      ),
    ]),
  ) as { [K in keyof F]: { [N in keyof F[K]]: ReturnType<typeof setting<typeof positive>> } };
}

function snakeCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

function isBlank(value: unknown): boolean {
  return (
    value === null || value === undefined || (typeof value === "string" && value.trim() === "")
  );
}

/** An env string as the number a numeric setting wants; anything else as it is. */
function toInput(type: z.ZodType, value: unknown): unknown {
  return typeof value === "string" && wantsNumber(type) ? toNumber(value) : value;
}

function wantsNumber(type: z.ZodType): boolean {
  const def = type._zod.def as { type: string; in?: z.ZodType };
  if (def.type === "number") return true;
  return def.type === "pipe" && def.in !== undefined && wantsNumber(def.in);
}

function toNumber(value: unknown): unknown {
  return typeof value === "string" ? Number(value.trim()) : value;
}

/** An https URL, or an http URL on the local host: the Ratel Cloud key goes to it. */
function cloudUrl() {
  return z.url({ protocol: /^https?$/ }).refine(
    (value) => {
      // z.url has already failed a value URL cannot read; its message is the one to show.
      if (!URL.canParse(value)) return true;
      const url = new URL(value);
      return (
        url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      );
    },
    { message: "Use an https URL; http is only for localhost." },
  );
}

function lower(value: unknown): unknown {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

/** The zfig error, with the env variable that sets the key and where the bad value came from. */
function withEnvName(error: ConfigError): ConfigError {
  const decision = error.diagnostics?.findLast(
    (event) => event.type === "sourceDecision" && event.key === error.path,
  );
  if (decision?.type !== "sourceDecision") return error;
  const env = decision.tried.find((source) => source.startsWith("env:"))?.slice("env:".length);
  if (!env) return error;
  const message = `${error.message}. Set it with the ${env} environment variable or "${error.path}" in the config file (this value came from ${decision.picked}).`;
  return new ConfigError(message, error.path, error.sensitive, error.diagnostics);
}
