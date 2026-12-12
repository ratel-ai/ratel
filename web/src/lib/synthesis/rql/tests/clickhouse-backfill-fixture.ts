import "@/lib/ingest/otlp/clickhouse-write";
import "@/lib/ingest/trace-events/clickhouse-write";
import "@/lib/ledger/turns/clickhouse-write";
import "@/lib/synthesis/traces/clickhouse-write";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { runBackfills, startBackfill } from "@/lib/platform/clickhouse/backfill";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import type { CopyDb } from "@/lib/platform/clickhouse/write";
import * as schema from "@/lib/platform/db/tables";
import { createPgRqlExecutor, type RqlPool } from "../adapters/pg-executor";
import type { RqlEngine } from "../domain/engine";
import type { RqlExecutor } from "../ports/executor";
import { createRqlTestClickHouse, type RqlTestClickHouse } from "./clickhouse-support";

/**
 * The fixture of a cross-engine test: the rows a test seeded in Postgres reach ClickHouse as in
 * a deployment, through the backfill of each project (`platform/clickhouse/backfill.ts`, every
 * one of the eight tables), not through rows written by hand. Then the same RQL runs on either
 * engine over the same data. The scorers and scores register their copy in `views/scorers`
 * (a higher layer): a test that seeds them imports `@/lib/views/scorers/clickhouse-write` itself.
 */
export async function backfillToClickHouse(
  ch: RqlTestClickHouse,
  db: unknown,
  projectIds: readonly string[],
  now: number = Date.now(),
): Promise<{ copied: number }> {
  const copyDb = db as CopyDb;
  for (const projectId of projectIds)
    await startBackfill(ch.telemetry.client, copyDb, projectId, now);
  let copied = 0;
  for (;;) {
    const run = await runBackfills(ch.telemetry.client, copyDb, {
      timeBudgetMs: 600_000,
      now: () => now,
    });
    copied += run.copied;
    if (run.days === 0) break;
  }
  return { copied };
}

/** The engine of the RQL integration tests: `TEST_RQL_ENGINE=clickhouse` (the CI job `clickhouse`), else Postgres. */
export const TEST_RQL_ENGINE: RqlEngine =
  process.env.TEST_RQL_ENGINE?.trim() === "clickhouse" ? "clickhouse" : "postgres";

/**
 * The executor of an RQL integration test, after its seed: on Postgres, the RQL pool over the
 * test's PGlite; on ClickHouse (`TEST_RQL_ENGINE=clickhouse` and `TEST_CLICKHOUSE_URL`), the
 * executor of the user of RQL, after the backfill of the projects from that PGlite. `close()`
 * drops the ClickHouse databases and users of the test.
 */
export async function testRqlExecutor(
  pglite: PGlite,
  pool: RqlPool,
  projectIds: readonly string[],
): Promise<{ executor: RqlExecutor; close(): Promise<void> }> {
  if (TEST_RQL_ENGINE === "postgres") {
    return { executor: createPgRqlExecutor(pool), close: async () => {} };
  }
  if (CLICKHOUSE_SKIP) throw new Error("TEST_RQL_ENGINE=clickhouse needs TEST_CLICKHOUSE_URL");
  const ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, drizzle(pglite, { schema }), projectIds);
  return { executor: ch.executor, close: () => ch.drop() };
}
