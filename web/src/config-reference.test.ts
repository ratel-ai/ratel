import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { OUTSIDE_CONFIG, renderSettingsReference, settingRows } from "@/config-reference";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

test("docs/settings.md is the reference config.ts generates", () => {
  assert.equal(
    read("docs/settings.md"),
    renderSettingsReference(),
    "docs/settings.md is out of date: run pnpm --filter @ratel/platform settings:generate",
  );
});

test("every setting has one row, and every non-tuning setting a description", () => {
  const rows = settingRows();
  const envs = rows.map((row) => row.env);
  assert.equal(new Set(envs).size, envs.length, "an env variable names two settings");
  assert.ok(rows.length > 200);
  const tuning =
    /^(traceTurns|traceSignals|traceOutcomes|traceWorkflows|intentEngine|queryIntents|toolExplorer|topics)\./;
  const bare = rows.filter((row) => !tuning.test(row.key) && !row.doc).map((row) => row.env);
  assert.deepEqual(bare, [], "describe these settings with a comment in config.ts");
});

test("every variable the Docker Compose files and the .env.example files set is in the reference", () => {
  const known = new Set([...settingRows(), ...OUTSIDE_CONFIG].map((row) => row.env));
  const named = new Set<string>();
  for (const file of [
    "docker-compose.yml",
    "docker-compose.collector.yml",
    "docker-compose.caddy.yml",
  ])
    for (const match of read(file).matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) named.add(match[1] ?? "");
  for (const file of [".env.example", "web/.env.example"])
    for (const match of read(file).matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm)) named.add(match[1] ?? "");
  assert.deepEqual([...named].filter((env) => !known.has(env)).sort(), []);
});

test("the descriptions come from the comments of config.ts", () => {
  const byEnv = new Map(settingRows().map((row) => [row.env, row]));
  assert.match(byEnv.get("DATABASE_SSL")?.doc ?? "", /`disable` turns TLS off/);
  assert.match(byEnv.get("FF_RQL_CLICKHOUSE")?.doc ?? "", /ClickHouse/);
  assert.equal(byEnv.get("APP_ROLE")?.values, "`all`, `api`, `worker`, `ingest`, `persist`");
  assert.equal(byEnv.get("DATA_RETENTION_ENABLED")?.values, "`1` for on; anything else is off");
  assert.equal(byEnv.get("FF_RQL_CLICKHOUSE")?.values, "`true`, `1`, `false` or `0`");
  assert.equal(byEnv.get("ANTHROPIC_API_KEY")?.sensitive, true);
  assert.equal(byEnv.get("OTEL_SPAN_RETENTION_DAYS")?.fallback, undefined);
  assert.match(byEnv.get("OTEL_SPAN_RETENTION_DAYS")?.doc ?? "", /90/);
});
