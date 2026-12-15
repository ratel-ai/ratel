import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import type { QueryScope } from "@/lib/synthesis/metrics/catalog";
import { runQuery } from "@/lib/synthesis/metrics/query";
import { PROJECT, seedMetricParity, traceDatabase } from "@/lib/synthesis/metrics/test-support";
import { dashboardTimeWindow } from "@/lib/views/dashboards/time-window";

/**
 * A dashboard's exact and relative ranges read their instants from ClickHouse (RTL-35). The
 * fixture (`seedMetricParity`) writes its traces to the test process's ClickHouse. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
let database: Awaited<ReturnType<typeof traceDatabase>>;

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  await seedMetricParity(database);
  // A trace after "now" on the same day: a custom day reads the whole day.
  await database.seed([
    {
      id: "s1",
      startedAt: "2026-11-02T13:00:00Z",
      root: { serviceName: "api" },
      spans: [{ tool: "outer" }],
    },
  ]);
});

after(async () => {
  if (skip) return;
  await database.client.close();
});

test("a dashboard's exact and relative ranges read their instants (RTL-35)", { skip }, async () => {
  // Nov 2 has t1 (09:10), t2 (09:40), t3 (11:00) and s1 (13:00).
  const count = metricQuery("trace_count", "count");
  const now = new Date("2026-11-02T12:00:00Z");
  const cases = [
    { search: { range: "custom", from: "2026-11-02", to: "2026-11-02" }, traces: 4 },
    {
      search: { range: "exact", from: "2026-11-02T09:00:00.000Z", to: "2026-11-02T10:00:00.000Z" },
      traces: 2,
    },
    { search: { from: "now-3h", to: "now" }, traces: 3 },
  ];
  for (const { search, traces } of cases) {
    const scope: QueryScope = dashboardTimeWindow(search, "30d", now).resolved;
    const read = await runQuery(PROJECT, count, scope, database.db);
    assert.equal(
      (read as { series: { total: number }[] }).series[0].total,
      traces,
      JSON.stringify(search),
    );
  }
});
