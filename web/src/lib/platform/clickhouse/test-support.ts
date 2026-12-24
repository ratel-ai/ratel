import { randomBytes } from "node:crypto";
import type { ClickHouseClient } from "@clickhouse/client";
import { resetConfigForTests } from "@/config";
import {
  type ClickHouseSettings,
  closeClickHouse,
  openClickHouse,
} from "@/lib/platform/clickhouse/client";
import { quoteIdentifier, runClickHouseMigrations } from "@/lib/platform/clickhouse/migrate";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";

const CLICKHOUSE_ENV = [
  "CLICKHOUSE_URL",
  "CLICKHOUSE_USER",
  "CLICKHOUSE_PASSWORD",
  "CLICKHOUSE_DATABASE",
] as const;

/**
 * Points the deployment's ClickHouse settings, so the shared client of the dual write, at this
 * server and database (or at `url`, a stopped server; null: no ClickHouse). Returns what puts the
 * settings back.
 */
export async function setClickHouseForWrites(
  settings: ClickHouseSettings,
  url: string | null = settings.url ?? null,
): Promise<() => Promise<void>> {
  const saved = Object.fromEntries(CLICKHOUSE_ENV.map((name) => [name, process.env[name]]));
  const values: Record<(typeof CLICKHOUSE_ENV)[number], string | undefined> = {
    CLICKHOUSE_URL: url ?? undefined,
    CLICKHOUSE_USER: settings.user,
    CLICKHOUSE_PASSWORD: settings.password,
    CLICKHOUSE_DATABASE: settings.database,
  };
  const apply = async (next: Record<string, string | undefined>) => {
    for (const name of CLICKHOUSE_ENV) {
      if (next[name] === undefined) delete process.env[name];
      else process.env[name] = next[name];
    }
    resetConfigForTests();
    await closeClickHouse();
    // The server of the tests is migrated (`createTestClickHouse`): the gates may use it.
    setClickHouseReadinessForTest(true);
  };
  await apply(values);
  return () => apply(saved);
}

/**
 * The ClickHouse server of the tests: the one shared way for the web suite to get one. ClickHouse
 * is required (ADR-0025), so every CI job that runs web tests starts one and sets
 * `TEST_CLICKHOUSE_URL`. On a laptop: `docker compose up -d clickhouse`, then
 * `TEST_CLICKHOUSE_URL=http://ratel:ratel@localhost:8123`. A test file that needs ClickHouse marks
 * its tests `test(name, { skip: CLICKHOUSE_SKIP }, ...)`: without the URL they skip on a laptop,
 * and in CI they run and fail, so a job that lost its ClickHouse cannot pass by skipping.
 */
export const TEST_CLICKHOUSE_URL = process.env.TEST_CLICKHOUSE_URL?.trim() || undefined;
export const CLICKHOUSE_SKIP = clickHouseSkip(TEST_CLICKHOUSE_URL, process.env.CI);

/** Why a ClickHouse test skips, or false when it runs: it always runs in CI. */
export function clickHouseSkip(url: string | undefined, ci: string | undefined): string | false {
  if (url) return false;
  if (ci && ci !== "0" && ci !== "false") return false;
  return "TEST_CLICKHOUSE_URL is not set";
}

export type TestClickHouse = {
  client: ClickHouseClient;
  settings: ClickHouseSettings;
  database: string;
  /** Drops the database and closes the client. */
  drop(): Promise<void>;
};

/** The settings of a test database on the server of `TEST_CLICKHOUSE_URL`. */
export function testClickHouseSettings(
  database: string,
  overrides: Partial<ClickHouseSettings> = {},
): ClickHouseSettings {
  if (!TEST_CLICKHOUSE_URL)
    throw new Error(
      "TEST_CLICKHOUSE_URL is not set: ClickHouse is required, start one (docker compose up -d clickhouse)",
    );
  const url = new URL(TEST_CLICKHOUSE_URL);
  const user = decodeURIComponent(url.username) || undefined;
  const password = decodeURIComponent(url.password) || undefined;
  url.username = "";
  url.password = "";
  return {
    url: url.toString().replace(/\/$/, ""),
    user,
    password,
    database,
    cluster: undefined,
    requestTimeoutMs: 30_000,
    rqlUser: "ratel_rql",
    rqlPassword: undefined,
    ...overrides,
  };
}

/**
 * A throwaway database for one test file, migrated with the files of `migrationsFolder` (the
 * telemetry migrations by default). Call `drop()` in `after`.
 */
export async function createTestClickHouse(
  options: { migrationsFolder?: string } = {},
): Promise<TestClickHouse> {
  const database = `ratel_test_${randomBytes(6).toString("hex")}`;
  const settings = testClickHouseSettings(database);
  await runClickHouseMigrations({
    settings,
    migrationsFolder: options.migrationsFolder,
    log: () => undefined,
  });
  const client = await openClickHouse(settings);
  return {
    client,
    settings,
    database,
    async drop() {
      try {
        await client.command({ query: `DROP DATABASE IF EXISTS ${quoteIdentifier(database)}` });
      } finally {
        await client.close();
      }
    },
  };
}

let processClickHouse: TestClickHouse | undefined;

/**
 * The ClickHouse of this test process: a migrated throwaway database on the server of
 * `TEST_CLICKHOUSE_URL`, made once by the test preload (`scripts/test-clickhouse.mts`), which
 * points the deployment's settings at it. Undefined without
 * `TEST_CLICKHOUSE_URL`.
 */
export function testProcessClickHouse(): TestClickHouse | undefined {
  return processClickHouse;
}

/**
 * An async insert waits for the server's busy window (50 ms) before it is written. A test inserts
 * one small batch after the other, so the window was most of the time of the suite. The settings
 * are on the test user, not on the client: the RQL login refuses settings.
 */
async function shortenInsertWait(): Promise<void> {
  const client = await openClickHouse(testClickHouseSettings("default"), { database: null });
  try {
    await client.command({
      query: `CREATE SETTINGS PROFILE IF NOT EXISTS ratel_test_inserts
        SETTINGS async_insert_use_adaptive_busy_timeout = 0, async_insert_busy_timeout_max_ms = 1
        TO CURRENT_USER`,
    });
  } finally {
    await client.close();
  }
}

/**
 * Merges the parts of this process's tables. A fixture leaves one part per insert, and each
 * `FINAL` read pays for every part: a suite with many reads of one fixture calls this after it.
 */
export async function mergeTestClickHouseParts(): Promise<void> {
  if (!processClickHouse) return;
  const { client } = processClickHouse;
  const tables = await client.query({
    query: `SELECT DISTINCT table FROM system.parts
      WHERE database = currentDatabase() AND active`,
    format: "JSONEachRow",
  });
  for (const { table } of await tables.json<{ table: string }>())
    await client.command({ query: `OPTIMIZE TABLE ${quoteIdentifier(table)} FINAL` });
}

/** The test preload's one call: makes this process's database and points the settings at it. */
export async function useTestClickHouseForProcess(): Promise<TestClickHouse | undefined> {
  if (!TEST_CLICKHOUSE_URL) return undefined;
  if (!processClickHouse) {
    await shortenInsertWait();
    processClickHouse = await createTestClickHouse();
  }
  await setClickHouseForWrites(processClickHouse.settings);
  resetConfigForTests();
  return processClickHouse;
}
