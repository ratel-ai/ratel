import { randomBytes } from "node:crypto";
import type { ClickHouseClient } from "@clickhouse/client";
import { openClickHouse } from "@/lib/platform/clickhouse/client";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import {
  createTestClickHouse,
  type TestClickHouse,
  testProcessClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import { createClickHouseRqlExecutor } from "../adapters/clickhouse-executor";
import { RQL_CLICKHOUSE_TABLES } from "../clickhouse/access";
import { migrateRqlClickHouse } from "../clickhouse/migrate";
import type { RqlExecutor } from "../ports/executor";

/**
 * The read side of RQL on the ClickHouse server of `TEST_CLICKHOUSE_URL`, for one test file: a
 * telemetry database, its RQL views database, and a user of RQL of its own (with its role, profile
 * and row policies). `drop()` removes all of them, and the telemetry database when it made it.
 */
export interface RqlTestClickHouse {
  telemetry: TestClickHouse;
  /** The database of the views. */
  rqlDatabase: string;
  user: string;
  password: string;
  /** A client logged in as the user of RQL. */
  rql: ClickHouseClient;
  executor: RqlExecutor;
  /** Inserts rows into a telemetry table; the columns left out take their defaults. */
  insert(table: string, rows: Record<string, unknown>[]): Promise<void>;
  drop(): Promise<void>;
}

export async function createRqlTestClickHouse(
  options: { telemetry?: TestClickHouse } = {},
): Promise<RqlTestClickHouse> {
  const own = !options.telemetry;
  const telemetry = options.telemetry ?? (await createTestClickHouse());
  const suffix = randomBytes(6).toString("hex");
  const rqlDatabase = `rql_test_${suffix}`;
  const user = `rql_test_${suffix}`;
  const password = randomBytes(16).toString("hex");
  const settings = { ...telemetry.settings, rqlUser: user, rqlPassword: password };
  await migrateRqlClickHouse({ settings, rqlDatabase, log: () => undefined });
  const rql = await openClickHouse({ ...settings, user, password }, { database: rqlDatabase });
  return {
    telemetry,
    rqlDatabase,
    user,
    password,
    rql,
    executor: createClickHouseRqlExecutor({ client: rql, password, database: rqlDatabase }),
    async insert(table, rows) {
      await telemetry.client.insert({ table, values: rows, format: "JSONEachRow" });
    },
    async drop() {
      await rql.close();
      const admin = telemetry.client;
      const name = quoteIdentifier;
      for (const table of RQL_CLICKHOUSE_TABLES) {
        await admin.command({
          query: `DROP ROW POLICY IF EXISTS ${name(`${user}_project`)} ON ${name(telemetry.database)}.${name(table)}`,
        });
      }
      await admin.command({ query: `DROP USER IF EXISTS ${name(user)}` });
      await admin.command({ query: `DROP SETTINGS PROFILE IF EXISTS ${name(`${user}_profile`)}` });
      await admin.command({ query: `DROP ROLE IF EXISTS ${name(`${user}_reader`)}` });
      await admin.command({ query: `DROP DATABASE IF EXISTS ${name(rqlDatabase)}` });
      if (own) await telemetry.drop();
    },
  };
}

/**
 * RQL over the ClickHouse database of this test process (`testProcessClickHouse()`), which the
 * seed helpers (`platform/clickhouse/seed/test-support.ts`) and the app's own writers write.
 * `drop()` removes the views and the user of RQL, never that database.
 */
export async function createProcessRqlClickHouse(): Promise<RqlTestClickHouse> {
  const telemetry = testProcessClickHouse();
  if (!telemetry)
    throw new Error(
      "TEST_CLICKHOUSE_URL is not set: RQL runs on ClickHouse, start one (docker compose up -d clickhouse)",
    );
  return createRqlTestClickHouse({ telemetry });
}

/** A time `hoursAgo` hours before `now`, as ClickHouse reads a DateTime64 in JSONEachRow. */
export function clickHouseTime(now: Date, hoursAgo = 0): string {
  return new Date(now.getTime() - hoursAgo * 3_600_000)
    .toISOString()
    .replace("T", " ")
    .replace("Z", "");
}
