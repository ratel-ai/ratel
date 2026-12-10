import { randomBytes } from "node:crypto";
import type { ClickHouseClient } from "@clickhouse/client";
import { type ClickHouseSettings, openClickHouse } from "@/lib/platform/clickhouse/client";
import { quoteIdentifier, runClickHouseMigrations } from "@/lib/platform/clickhouse/migrate";

/**
 * The ClickHouse server of the tests (the CI job `clickhouse` starts one). Without it, a test file
 * that needs ClickHouse skips: `test(name, { skip: CLICKHOUSE_SKIP }, ...)`.
 */
export const TEST_CLICKHOUSE_URL = process.env.TEST_CLICKHOUSE_URL?.trim() || undefined;
export const CLICKHOUSE_SKIP = TEST_CLICKHOUSE_URL ? false : "TEST_CLICKHOUSE_URL is not set";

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
  if (!TEST_CLICKHOUSE_URL) throw new Error("TEST_CLICKHOUSE_URL is not set");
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
