import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { clickHouseEnabled } from "@/lib/platform/clickhouse/client";
import { bootPlan, clickHouseMigratesOnBoot, skippedMigrationMessage } from "./boot-plan";

/** The settings `env` resolves to (`web/src/config.ts`). */
const config = (env: Record<string, string> = {}) => resolveConfig({ env });

const DB = { DATABASE_URL: "postgres://localhost/ratel" };

test("with no APP_ROLE one process migrates and ticks in process, as before", () => {
  assert.deepEqual(bootPlan(config(DB)), { role: "all", migrate: true, tick: "scheduler" });
  assert.deepEqual(bootPlan(config({ ...DB, RATEL_CRON: "inprocess", APP_ROLE: "all" })), {
    role: "all",
    migrate: true,
    tick: "scheduler",
  });
});

test("with an external scheduler the all-in-one process leaves the tick to its caller", () => {
  assert.equal(bootPlan(config({ ...DB, RATEL_CRON: "external" })).tick, "external");
  assert.equal(bootPlan(config({ ...DB, RATEL_COMPOSITION: "cloud" })).tick, "external");
});

test("an API-only process migrates and runs no tick in either cron mode", () => {
  assert.deepEqual(bootPlan(config({ ...DB, APP_ROLE: "api" })), {
    role: "api",
    migrate: true,
    tick: "none",
  });
  assert.equal(bootPlan(config({ ...DB, APP_ROLE: "api", RATEL_CRON: "inprocess" })).tick, "none");
  assert.equal(bootPlan(config({ ...DB, APP_ROLE: "api", RATEL_CRON: "external" })).tick, "none");
});

test("the worker is its own clock in either cron mode and never migrates", () => {
  assert.deepEqual(bootPlan(config({ ...DB, APP_ROLE: "worker" })), {
    role: "worker",
    migrate: false,
    tick: "worker",
  });
  assert.equal(
    bootPlan(config({ ...DB, APP_ROLE: "worker", RATEL_CRON: "external" })).tick,
    "worker",
  );
  assert.equal(
    bootPlan(config({ ...DB, APP_ROLE: "worker", DATABASE_MIGRATE_ON_BOOT: "1" })).migrate,
    false,
    "the flag does not make a worker migrate",
  );
});

test("the migration flag still decides for the processes that may migrate", () => {
  assert.equal(bootPlan(config({ ...DB, DATABASE_MIGRATE_ON_BOOT: "0" })).migrate, false);
  assert.equal(
    bootPlan(config({ ...DB, APP_ROLE: "api", DATABASE_MIGRATE_ON_BOOT: "0" })).migrate,
    false,
  );
  assert.equal(bootPlan(config({ ...DB, RATEL_COMPOSITION: "cloud" })).migrate, false);
  assert.equal(bootPlan(config({})).migrate, false, "never without a database");
});

test("a process that never migrates says so; the worker's words are the ones CI greps for", () => {
  // .github/workflows/ci.yml (platform-quick-start) greps the worker's log for this exact phrase.
  assert.match(skippedMigrationMessage("worker") ?? "", /the worker never migrates/);
  assert.match(skippedMigrationMessage("ingest") ?? "", /the ingest process never migrates/);
  assert.match(skippedMigrationMessage("persist") ?? "", /the persist process never migrates/);
  assert.equal(skippedMigrationMessage("all"), null);
  assert.equal(skippedMigrationMessage("api"), null);
});

test("ClickHouse is on only with a URL, and migrates with the process that migrates Postgres", () => {
  const db = { DATABASE_URL: "postgres://localhost/ratel" };
  const ch = { CLICKHOUSE_URL: "http://localhost:8123" };
  assert.equal(clickHouseEnabled(resolveConfig({ env: db })), false);
  assert.equal(clickHouseMigratesOnBoot(resolveConfig({ env: db })), false);
  assert.equal(clickHouseEnabled(resolveConfig({ env: { ...db, ...ch } })), true);
  assert.equal(clickHouseMigratesOnBoot(resolveConfig({ env: { ...db, ...ch } })), true);
  assert.equal(
    clickHouseMigratesOnBoot(resolveConfig({ env: { ...db, ...ch, APP_ROLE: "worker" } })),
    false,
  );
  assert.equal(
    clickHouseMigratesOnBoot(
      resolveConfig({ env: { ...db, ...ch, DATABASE_MIGRATE_ON_BOOT: "0" } }),
    ),
    false,
  );
});
