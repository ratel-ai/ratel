import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  ConfigError,
  checkClickHouseRequired,
  getConfig,
  resetConfigForTests,
  resolveConfig,
} from "@/config";
import { CORE_FLAGS } from "@/lib/contracts/feature-flags";

const dir = mkdtempSync(path.join(tmpdir(), "ratel-config-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function configFile(name: string, values: unknown): string {
  const file = path.join(dir, name);
  writeFileSync(file, JSON.stringify(values));
  return file;
}

function configErrorOf(run: () => unknown): ConfigError {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof ConfigError, `expected a ConfigError, got ${String(error)}`);
    return error;
  }
  assert.fail("expected the config to fail");
}

test("defaults when nothing is set", () => {
  const config = resolveConfig();
  assert.equal(config.app.composition, "oss");
  assert.equal(config.app.name, "Ratel");
  assert.equal(config.app.baseUrl, "http://localhost:3000");
  assert.equal(config.app.environment, "development");
  assert.equal(config.app.role, "all");
  assert.equal(config.database.url, undefined);
  assert.equal(config.database.poolMax, 10);
  assert.equal(config.database.readTimeoutMs, 15_000);
  assert.equal(config.jobs.runningPerProject, 1);
  assert.equal(config.ingest.queue, "direct");
  assert.equal(config.traceTurns.stepCap, 40);
  assert.equal(config.traceSignals.floors.magnet.minTop3Low, 0.05);
  assert.equal(config.experimentalFeatures, false);
});

test("env only", () => {
  const config = resolveConfig({
    env: {
      DATABASE_URL: "postgres://env@localhost/ratel",
      DATABASE_POOL_MAX: "25",
      APP_ROLE: " Worker ",
      TRACE_SIGNALS_MAGNET_MIN_IMPRESSIONS: "80",
    },
  });
  assert.equal(config.database.url, "postgres://env@localhost/ratel");
  assert.equal(config.database.poolMax, 25);
  assert.equal(config.app.role, "worker");
  assert.equal(config.traceSignals.floors.magnet.minImpressions, 80);
});

test("INGEST_QUEUE names a known queue, from the environment or the file", () => {
  const queue = (value: string) => resolveConfig({ env: { INGEST_QUEUE: value } }).ingest.queue;
  assert.equal(queue(" Kafka "), "kafka");
  assert.equal(queue("  "), "direct");
  const configPath = configFile("ingest-queue.json", { ingest: { queue: "kafka" } });
  assert.equal(resolveConfig({ configPath }).ingest.queue, "kafka");
  for (const value of ["memory", "postgres"]) {
    assert.match(configErrorOf(() => queue(value)).message, /INGEST_QUEUE/);
  }
});

test("the Kafka writer is off by default, and INGEST_QUEUE=kafka leaves it off", () => {
  assert.equal(resolveConfig().ingest.kafka.write, false);
  const reading = resolveConfig({
    env: {
      INGEST_QUEUE: "kafka",
      INGEST_KAFKA_BROKERS: "localhost:9092",
      INGEST_KAFKA_TOPICS: "ratel-ingest",
    },
  });
  assert.equal(reading.ingest.queue, "kafka");
  assert.equal(reading.ingest.kafka.write, false);
  assert.equal(reading.ingest.kafka.writeTopic, undefined);
});

test("INGEST_KAFKA_WRITE turns the writer on only with brokers and a topic", () => {
  const writer = (env: Record<string, string>) =>
    resolveConfig({ env: { INGEST_KAFKA_WRITE: "1", ...env } });
  const on = writer({
    INGEST_KAFKA_BROKERS: "localhost:9092",
    INGEST_KAFKA_WRITE_TOPIC: " ratel-ingest ",
  });
  assert.equal(on.ingest.kafka.write, true);
  assert.equal(on.ingest.kafka.writeTopic, "ratel-ingest");
  assert.equal(on.ingest.queue, "direct", "the writer does not imply the reader");
  assert.match(
    configErrorOf(() => writer({ INGEST_KAFKA_WRITE_TOPIC: "ratel-ingest" })).message,
    /INGEST_KAFKA_WRITE=1 needs INGEST_KAFKA_BROKERS/,
  );
  assert.match(
    configErrorOf(() => writer({ INGEST_KAFKA_BROKERS: "localhost:9092" })).message,
    /INGEST_KAFKA_WRITE=1 needs INGEST_KAFKA_WRITE_TOPIC/,
  );
  assert.equal(resolveConfig({ env: { INGEST_KAFKA_WRITE: "0" } }).ingest.kafka.write, false);
  for (const value of ["yes", "on", "kafka"]) {
    assert.match(
      configErrorOf(() => resolveConfig({ env: { INGEST_KAFKA_WRITE: value } })).message,
      /INGEST_KAFKA_WRITE/,
    );
  }
  const configPath = configFile("ingest-writer.json", {
    ingest: { kafka: { write: true, brokers: "localhost:9092", writeTopic: "ratel-ingest" } },
  });
  assert.equal(resolveConfig({ configPath }).ingest.kafka.write, true);
});

test("file only", () => {
  const configPath = configFile("file-only.json", {
    database: { url: "postgres://file@localhost/ratel", poolMax: 4 },
    app: { name: "Ratel Staging" },
    flags: { rankingCatalogDrift: true },
  });
  const config = resolveConfig({ configPath });
  assert.equal(config.database.url, "postgres://file@localhost/ratel");
  assert.equal(config.database.poolMax, 4);
  assert.equal(config.app.name, "Ratel Staging");
  assert.equal(config.flags.rankingCatalogDrift, true);
});

test("RQL_DATABASE_URL is the RQL database, unset by default", () => {
  assert.equal(resolveConfig().database.rqlUrl, undefined);
  const config = resolveConfig({ env: { RQL_DATABASE_URL: " postgres://rql@replica/ratel " } });
  assert.equal(config.database.rqlUrl, "postgres://rql@replica/ratel");
  assert.equal(resolveConfig({ env: { RQL_DATABASE_URL: "" } }).database.rqlUrl, undefined);
});

test("CONFIG_PATH in the environment names the file", () => {
  const configPath = configFile("config-path.json", { jobs: { runningPerProject: 3 } });
  assert.equal(resolveConfig({ env: { CONFIG_PATH: configPath } }).jobs.runningPerProject, 3);
});

test("env and file mixed: each setting from wherever it is set", () => {
  const configPath = configFile("mixed.json", {
    database: { poolMax: 4 },
    app: { name: "From file" },
  });
  const config = resolveConfig({
    configPath,
    env: { DATABASE_URL: "postgres://env@localhost/ratel" },
  });
  assert.equal(config.database.url, "postgres://env@localhost/ratel");
  assert.equal(config.database.poolMax, 4);
  assert.equal(config.app.name, "From file");
});

test("precedence: env over file over default", () => {
  const configPath = configFile("precedence.json", {
    database: { poolMax: 4, connectTimeoutMs: 9_000 },
  });
  const config = resolveConfig({ configPath, env: { DATABASE_POOL_MAX: "30" } });
  assert.equal(config.database.poolMax, 30, "env wins over the file");
  assert.equal(config.database.connectTimeoutMs, 9_000, "the file wins over the default");
  assert.equal(config.database.queryTimeoutMs, 120_000, "the default answers last");
});

test("a blank env value reads as unset", () => {
  const config = resolveConfig({
    env: { DATABASE_POOL_MAX: "  ", APP_NAME: "", DATABASE_URL: "" },
  });
  assert.equal(config.database.poolMax, 10);
  assert.equal(config.app.name, "Ratel");
  assert.equal(config.database.url, undefined);
});

test("an invalid number fails with a ConfigError naming the path and the env var", () => {
  const error = configErrorOf(() => resolveConfig({ env: { DATABASE_POOL_MAX: "many" } }));
  assert.equal(error.path, "database.poolMax");
  assert.match(error.message, /database\.poolMax/);
  assert.match(error.message, /DATABASE_POOL_MAX/);
});

test("a key that cannot go in an HTTP header fails at load, naming the setting", () => {
  for (const [env, path] of [
    ["ANTHROPIC_API_KEY", "anthropic.apiKey"],
    ["OPENAI_API_KEY", "openai.apiKey"],
    ["MODEL_API_KEY", "modelVendor.apiKey"],
  ] as const) {
    const error = configErrorOf(() => resolveConfig({ env: { [env]: "sk-ant-…" } }));
    assert.equal(error.path, path);
    assert.match(error.message, new RegExp(env));
    assert.match(error.message, /HTTP header/);
    assert.ok(!error.message.includes("sk-ant"), "the value is not printed");
  }
  configErrorOf(() => resolveConfig({ env: { ANTHROPIC_API_KEY: "sk-ant-\x01" } }));
  const ok = resolveConfig({ env: { ANTHROPIC_API_KEY: "  sk-ant-api03-abc_DEF-123  " } });
  assert.equal(ok.anthropic.apiKey, "sk-ant-api03-abc_DEF-123");
  assert.equal(
    resolveConfig({ env: { ANTHROPIC_API_KEY: "REPLACE_ME" } }).anthropic.apiKey,
    undefined,
  );
});

test("an invalid value in the file fails too", () => {
  const configPath = configFile("invalid.json", { database: { poolMax: "many" } });
  const error = configErrorOf(() => resolveConfig({ configPath }));
  assert.equal(error.path, "database.poolMax");
  assert.match(error.message, /DATABASE_POOL_MAX/);
});

test("MAX_INDEXED_PROPERTIES_PER_PROJECT is a whole number of 0 or more, 20 when unset", () => {
  const limit = (value: string) =>
    resolveConfig({ env: { MAX_INDEXED_PROPERTIES_PER_PROJECT: value } }).ingest
      .maxIndexedPropertiesPerProject;
  assert.equal(resolveConfig().ingest.maxIndexedPropertiesPerProject, 20);
  assert.equal(limit(" "), 20);
  assert.equal(limit("30"), 30);
  assert.equal(limit("0"), 0);
  for (const value of ["-1", "2.5", "many"])
    assert.match(configErrorOf(() => limit(value)).message, /MAX_INDEXED_PROPERTIES_PER_PROJECT/);
  const configPath = configFile("indexed.json", { ingest: { maxIndexedPropertiesPerProject: 7 } });
  assert.equal(resolveConfig({ configPath }).ingest.maxIndexedPropertiesPerProject, 7);
});

test("a CONFIG_PATH that names no file fails", () => {
  configErrorOf(() => resolveConfig({ configPath: path.join(dir, "missing.json") }));
});

test("flags are unset by default: the edition decides, else off", () => {
  const { flags } = resolveConfig();
  for (const flag of CORE_FLAGS) assert.equal(flags[flag], undefined, flag);
});

test("a flag reads true, 1, false and 0 in any case, trimmed", () => {
  for (const [raw, expected] of [
    ["true", true],
    [" TRUE ", true],
    ["1", true],
    ["false", false],
    ["False", false],
    ["0", false],
  ] as const) {
    assert.equal(
      resolveConfig({ env: { FF_RANKING_CATALOG_DRIFT: raw } }).flags.rankingCatalogDrift,
      expected,
      raw,
    );
  }
});

test("each flag has its own env var and file key", () => {
  const env = {
    FF_RANKING_CATALOG_DRIFT: "1",
    FF_MCP_APPS: "1",
    FF_PII_REDACTION: "1",
    FF_SENTIMENT_ANALYSIS: "1",
    FF_EVALS: "1",
    FF_HALLUCINATION_DETECTION: "1",
    FF_SESSION_ISSUES: "1",
    FF_SESSION_ISSUE_MODEL: "1",
    FF_UNIFIED_RUN_STATUS: "1",
    FF_HEALTH_FIXED_WINDOW: "1",
    FF_ONBOARDING_FLOW: "1",
    FF_AGENT_CONNECT: "1",
    FF_RQL_CLICKHOUSE: "1",
    FF_RQL_CLICKHOUSE_SHADOW: "1",
  };
  const fromEnv = resolveConfig({ env }).flags;
  const fromFile = resolveConfig({
    configPath: configFile("flags.json", {
      flags: Object.fromEntries(CORE_FLAGS.map((flag) => [flag, false])),
    }),
  }).flags;
  for (const flag of CORE_FLAGS) {
    assert.equal(fromEnv[flag], true, flag);
    assert.equal(fromFile[flag], false, flag);
  }
});

test("one flag, evals, gates Ratel sandboxes and evals: no other flag is theirs", () => {
  assert.deepEqual(
    [...CORE_FLAGS],
    [
      "rankingCatalogDrift",
      "mcpApps",
      "piiRedaction",
      "evals",
      "sentimentAnalysis",
      "hallucinationDetection",
      "sessionIssues",
      "sessionIssueModel",
      "unifiedRunStatus",
      "healthFixedWindow",
      "onboardingFlow",
      "agentConnect",
      "rqlClickhouse",
      "rqlClickhouseShadow",
    ],
  );
  assert.deepEqual(Object.keys(resolveConfig().flags).sort(), [...CORE_FLAGS].sort());
});

test("any other flag value fails with a clear ConfigError", () => {
  const error = configErrorOf(() => resolveConfig({ env: { FF_MCP_APPS: "yes" } }));
  assert.equal(error.path, "flags.mcpApps");
  assert.match(error.message, /FF_MCP_APPS/);
  assert.match(error.message, /true.*1.*false.*0/);
});

test("RATEL_EXPERIMENTAL_FEATURES is experimentalFeatures", () => {
  assert.equal(
    resolveConfig({ env: { RATEL_EXPERIMENTAL_FEATURES: "true" } }).experimentalFeatures,
    true,
  );
  assert.equal(
    resolveConfig({ env: { RATEL_EXPERIMENTAL_FEATURES: "0" } }).experimentalFeatures,
    false,
  );
  const configPath = configFile("experimental.json", { experimentalFeatures: true });
  assert.equal(resolveConfig({ configPath }).experimentalFeatures, true);
  configErrorOf(() => resolveConfig({ env: { RATEL_EXPERIMENTAL_FEATURES: "on" } }));
});

test("a secret still at the Terraform placeholder reads as unset", () => {
  const config = resolveConfig({
    env: { ANTHROPIC_API_KEY: "REPLACE_ME", OPENAI_API_KEY: " sk-1 " },
  });
  assert.equal(config.anthropic.apiKey, undefined);
  assert.equal(config.openai.apiKey, "sk-1");
});

test("the Bedrock bearer token comes from env or file; blank and the placeholder read as unset", () => {
  assert.equal(
    resolveConfig({ env: { AWS_BEARER_TOKEN_BEDROCK: " tok " } }).anthropic.bedrockBearerToken,
    "tok",
  );
  const configPath = configFile("bedrock-token.json", {
    anthropic: { bedrockBearerToken: "from-file" },
  });
  assert.equal(resolveConfig({ configPath }).anthropic.bedrockBearerToken, "from-file");
  for (const raw of ["", "  ", "REPLACE_ME"]) {
    const { anthropic } = resolveConfig({ env: { AWS_BEARER_TOKEN_BEDROCK: raw } });
    assert.equal(anthropic.bedrockBearerToken, undefined, JSON.stringify(raw));
  }
});

test("override sets values over every source, for tests", () => {
  const config = resolveConfig({
    env: { FF_RANKING_CATALOG_DRIFT: "0" },
    override: { flags: { rankingCatalogDrift: true } },
  });
  assert.equal(config.flags.rankingCatalogDrift, true);
});

test("getConfig reads the process environment once, until a test resets it", () => {
  const saved = process.env.DATABASE_POOL_MAX;
  try {
    process.env.DATABASE_POOL_MAX = "17";
    resetConfigForTests();
    assert.equal(getConfig().database.poolMax, 17);
    process.env.DATABASE_POOL_MAX = "18";
    assert.equal(getConfig().database.poolMax, 17, "memoized");
    resetConfigForTests();
    assert.equal(getConfig().database.poolMax, 18);
  } finally {
    if (saved === undefined) delete process.env.DATABASE_POOL_MAX;
    else process.env.DATABASE_POOL_MAX = saved;
    resetConfigForTests();
  }
});

test("a RATEL_CLOUD_URL that is not a URL fails with a ConfigError, not a TypeError", () => {
  const error = configErrorOf(() => resolveConfig({ env: { RATEL_CLOUD_URL: "app.ratel.sh" } }));
  assert.equal(error.path, "ratelCloud.url");
  assert.match(error.message, /RATEL_CLOUD_URL/);
});

test("the OIDC sign-in reads its lists lower case, and is off when unset", () => {
  assert.equal(resolveConfig().login.oidc.issuer, undefined);
  const config = resolveConfig({
    env: {
      RATEL_OIDC_ISSUER: "https://accounts.google.com",
      RATEL_OIDC_CLIENT_ID: "id",
      RATEL_OIDC_CLIENT_SECRET: "value",
      RATEL_OIDC_ALLOWED_DOMAINS: " Acme.com, @example.org ,",
      RATEL_OIDC_ALLOWED_EMAILS: "Guest@Other.test",
    },
  });
  assert.deepEqual(config.login.oidc.allowedDomains, ["acme.com", "example.org"]);
  assert.deepEqual(config.login.oidc.allowedEmails, ["guest@other.test"]);
});

test("an OIDC issuer without its client or without allowed users fails at boot", () => {
  const base = { RATEL_OIDC_ISSUER: "https://accounts.google.com" };
  assert.match(
    configErrorOf(() => resolveConfig({ env: { ...base, RATEL_OIDC_ALLOWED_DOMAINS: "acme.com" } }))
      .message,
    /RATEL_OIDC_CLIENT_ID and RATEL_OIDC_CLIENT_SECRET/,
  );
  assert.match(
    configErrorOf(() =>
      resolveConfig({
        env: { ...base, RATEL_OIDC_CLIENT_ID: "id", RATEL_OIDC_CLIENT_SECRET: "value" },
      }),
    ).message,
    /RATEL_OIDC_ALLOWED_DOMAINS or RATEL_OIDC_ALLOWED_EMAILS/,
  );
  assert.equal(
    configErrorOf(() => resolveConfig({ env: { RATEL_OIDC_ISSUER: "http://idp.example.com" } }))
      .path,
    "login.oidc.issuer",
  );
});

test("CLICKHOUSE_ONLY is off by default and stops the start without CLICKHOUSE_URL", () => {
  assert.equal(resolveConfig().telemetry.clickhouse.only, false);
  const error = configErrorOf(() => resolveConfig({ env: { CLICKHOUSE_ONLY: "1" } }));
  assert.equal(error.path, "telemetry.clickhouse.url");
  assert.match(error.message, /CLICKHOUSE_ONLY=1 needs CLICKHOUSE_URL/);
  const on = resolveConfig({
    env: { CLICKHOUSE_ONLY: "true", CLICKHOUSE_URL: "http://localhost:8123" },
  }).telemetry.clickhouse;
  assert.equal(on.only, true);
});

test("a server does not start without CLICKHOUSE_URL: the error names the setting", () => {
  const error = configErrorOf(() => checkClickHouseRequired(resolveConfig()));
  assert.equal(error.path, "telemetry.clickhouse.url");
  assert.match(
    error.message,
    /CLICKHOUSE_URL \(or "telemetry\.clickhouse\.url" in the config file\) is not set/,
  );
  assert.doesNotThrow(() =>
    checkClickHouseRequired(resolveConfig({ env: { CLICKHOUSE_URL: "http://localhost:8123" } })),
  );
});

test("ClickHouse is off by default and reads its settings from the environment or the file", () => {
  const off = resolveConfig().telemetry.clickhouse;
  assert.equal(off.url, undefined);
  assert.equal(off.cluster, undefined);
  assert.equal(off.database, "ratel");
  assert.equal(off.requestTimeoutMs, 30_000);
  assert.equal(off.rqlUser, "ratel_rql");
  assert.equal(off.rqlPassword, undefined);

  const on = resolveConfig({
    env: {
      CLICKHOUSE_URL: " http://localhost:8123 ",
      CLICKHOUSE_USER: "ratel",
      CLICKHOUSE_DATABASE: "telemetry",
      CLICKHOUSE_CLUSTER: "ratel",
      CLICKHOUSE_REQUEST_TIMEOUT_MS: "5000",
      CLICKHOUSE_RQL_USER: "rql",
    },
  }).telemetry.clickhouse;
  assert.equal(on.rqlUser, "rql");
  assert.equal(on.url, "http://localhost:8123");
  assert.equal(on.user, "ratel");
  assert.equal(on.database, "telemetry");
  assert.equal(on.cluster, "ratel");
  assert.equal(on.requestTimeoutMs, 5000);

  const configPath = configFile("clickhouse.json", {
    telemetry: { clickhouse: { url: "http://ch:8123", database: "t" } },
  });
  const fromFile = resolveConfig({ configPath }).telemetry.clickhouse;
  assert.equal(fromFile.url, "http://ch:8123");
  assert.equal(fromFile.database, "t");
});

test("a ClickHouse password left as REPLACE_ME reads as unset", () => {
  const config = resolveConfig({ env: { CLICKHOUSE_PASSWORD: "REPLACE_ME" } });
  assert.equal(config.telemetry.clickhouse.password, undefined);
});
