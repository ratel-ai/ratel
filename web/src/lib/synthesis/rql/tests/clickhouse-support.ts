import { randomBytes } from "node:crypto";
import type { ClickHouseClient } from "@clickhouse/client";
import { openClickHouse } from "@/lib/platform/clickhouse/client";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import { createTestClickHouse, type TestClickHouse } from "@/lib/platform/clickhouse/test-support";
import { createClickHouseRqlExecutor } from "../adapters/clickhouse-executor";
import { RQL_CLICKHOUSE_TABLES } from "../clickhouse/access";
import { migrateRqlClickHouse } from "../clickhouse/migrate";
import type { RqlExecutor } from "../ports/executor";

/**
 * The read side of RQL on the ClickHouse server of `TEST_CLICKHOUSE_URL`, for one test file: a
 * throwaway telemetry database, its RQL views database, and a user of RQL of its own (with its
 * role, profile and row policies). `drop()` removes all of them.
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

export async function createRqlTestClickHouse(): Promise<RqlTestClickHouse> {
  const telemetry = await createTestClickHouse();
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
      await telemetry.drop();
    },
  };
}

/** A time `hoursAgo` hours before `now`, as ClickHouse reads a DateTime64 in JSONEachRow. */
export function clickHouseTime(now: Date, hoursAgo = 0): string {
  return new Date(now.getTime() - hoursAgo * 3_600_000)
    .toISOString()
    .replace("T", " ")
    .replace("Z", "");
}
