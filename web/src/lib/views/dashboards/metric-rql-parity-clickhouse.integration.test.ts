import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import { PROJECT } from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import { createRqlTestClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-support";
import "@/lib/views/scorers/clickhouse-write";
import { metricRqlParitySuite } from "./metric-rql-parity-suite";

/**
 * The parity matrix of the form and RQL, with RQL on ClickHouse: the fixture is seeded in
 * Postgres and reaches ClickHouse through the backfill (`metric-rql-parity-suite.ts`). The form
 * side reads Postgres, so a difference is one of the engines. Without `TEST_CLICKHOUSE_URL` it
 * skips; the CI job `clickhouse` runs it.
 */
metricRqlParitySuite({
  name: "clickhouse",
  skip: CLICKHOUSE_SKIP,
  async open(database) {
    const ch = await createRqlTestClickHouse();
    await backfillToClickHouse(ch, database.db, [PROJECT]);
    return { executor: ch.executor, close: () => ch.drop() };
  },
});
