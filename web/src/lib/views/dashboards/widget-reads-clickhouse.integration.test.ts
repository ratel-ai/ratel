import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  type Aggregation,
  type Dimension,
  flowQuery,
  funnelQuery,
  geographyQuery,
  type MetricQuery,
  metricQuery,
  type Query,
  type QueryFilters,
  stepFlowQuery,
} from "@/lib/contracts/query";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import { METRICS, type QueryScope } from "@/lib/synthesis/metrics/catalog";
import { topGroupValues } from "@/lib/synthesis/metrics/groups";
import { runQuery } from "@/lib/synthesis/metrics/query";
import {
  PARITY_SCORERS,
  PARITY_WINDOW,
  PROJECT,
  seedMetricParity,
  traceDatabase,
} from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { dashboardTimeWindow } from "@/lib/views/dashboards/time-window";
import "@/lib/views/scorers/clickhouse-write";
import "@/lib/views/scorers/metrics";

/**
 * The widget reads of the metric catalog give the same answer from ClickHouse as from Postgres
 * (ADR-0025, stage 5): the metric form, the map, the flows, the step flows, the funnels and the
 * values of a group-by. The parity fixture and a few traces of nested calls are seeded in Postgres
 * and reach ClickHouse through the backfill; each query runs on both stores. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
let database: Awaited<ReturnType<typeof traceDatabase>>;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  await seedMetricParity(database);
  await seedSteps(database);
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, database.db, [PROJECT]);
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await database.client.close();
});

const SCOPE: QueryScope = { ...PARITY_WINDOW };
const KNOWN: QueryScope = { ...PARITY_WINDOW, by: "known" };

const FILTERS: QueryFilters[] = [
  {},
  { models: ["model-b"] },
  { tools: ["read", "search"] },
  { agents: ["helper"] },
  { services: ["worker"] },
  { environments: ["prod"] },
  { status: "failed" },
  { minTokens: 100 },
  { environments: ["prod"], and: [{ models: ["model-a"] }] },
];

test("the metric form reads the same from both stores", { skip }, async () => {
  let cells = 0;
  for (const metric of METRICS) {
    if (metric.source === "context") continue;
    for (const aggregation of metric.aggregations as readonly Aggregation[]) {
      const groupings: Dimension[][] = [[], ...metric.dimensions.map((d) => [d])];
      if (metric.dimensions.includes("environment") && metric.dimensions.includes("model"))
        groupings.push(["environment", "model"]);
      for (const dimensions of groupings)
        for (const bucket of [undefined, "hour", "day"] as const)
          for (const scope of [SCOPE, KNOWN]) {
            await same(
              metricQuery(metric.id, aggregation, { dimensions, ...(bucket ? { bucket } : {}) }),
              scope,
            );
            cells++;
          }
      if (metric.filterable)
        for (const filters of FILTERS) {
          for (const dimensions of [[], ["model"]] as Dimension[][]) {
            await same(metricQuery(metric.id, aggregation, { dimensions, filters }), SCOPE);
            await same(metricQuery(metric.id, aggregation, { dimensions }), {
              ...SCOPE,
              filter: filters,
            });
            cells += 2;
          }
          if (metric.source === "scores")
            await same(
              metricQuery(metric.id, aggregation, {
                filters: { ...filters, scorer: { id: PARITY_SCORERS.polite } },
              } as Partial<MetricQuery>),
              SCOPE,
            );
        }
    }
  }
  assert.ok(cells > 300, `${cells} cells`);
});

test("the map reads the same from both stores", { skip }, async () => {
  for (const filters of FILTERS)
    for (const country of [undefined, "US"]) {
      for (const [measure, aggregation] of [
        ["trace_count", "count"],
        ["latency", "p95"],
        ["error_rate", "rate"],
        ["scorer_pass_rate", "rate"],
      ] as const)
        await same(
          geographyQuery(measure, aggregation, { filters, ...(country ? { country } : {}) }),
          SCOPE,
          // Its own resolver: the setting of the deployment is not what is compared.
        );
    }
});

test("the flows, step flows and funnels read the same steps from both stores", {
  skip,
}, async () => {
  for (const filters of FILTERS) {
    for (const node of ["tool", "skill", "agent"] as const)
      await same(flowQuery(node, { filters }), SCOPE);
    for (const node of ["tool", "skill", "agent", "mcp_server", "model"] as const)
      for (const start of ["none", "agent"] as const)
        await same(stepFlowQuery(node, { filters, start }), SCOPE);
  }
  await same(
    funnelQuery([
      { name: "search", condition: { type: "tool", name: "search" } },
      {
        name: "polite",
        condition: { type: "scorer", scorer: { id: PARITY_SCORERS.polite }, result: "passed" },
      },
    ] as Parameters<typeof funnelQuery>[0]),
    SCOPE,
  );
  await same(
    funnelQuery(
      [
        {
          name: "depth",
          condition: { type: "scorer", scorer: { id: PARITY_SCORERS.depth }, atLeast: 3 },
        },
        { name: "nested", condition: { type: "tool", name: "inner" } },
      ] as Parameters<typeof funnelQuery>[0],
      { order: "any_order" } as Parameters<typeof funnelQuery>[1],
    ),
    SCOPE,
  );
});

test("the values of a group-by are the same from both stores", { skip }, async () => {
  for (const groupBy of ["user", "session", "task"] as const)
    for (const filters of FILTERS)
      for (const scope of [SCOPE, KNOWN]) {
        const query = flowQuery("tool", { filters, groupBy });
        const pg = await withTelemetryReads("postgres", () =>
          topGroupValues(PROJECT, query, scope, database.db),
        );
        const fromCh = await withTelemetryReads("clickhouse", () =>
          topGroupValues(PROJECT, query, scope, database.db),
        );
        assert.deepEqual(fromCh, pg, `${groupBy} ${JSON.stringify(filters)}`);
      }
});

test("a dashboard's exact and relative ranges read their instants from both stores (RTL-35)", {
  skip,
}, async () => {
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
    for (const store of ["postgres", "clickhouse"] as const) {
      const read = await withTelemetryReads(store, () =>
        runQuery(PROJECT, count, scope, database.db),
      );
      assert.equal(
        (read as { series: { total: number }[] }).series[0].total,
        traces,
        `${store} ${JSON.stringify(search)}`,
      );
    }
    await same(count, scope);
  }
});

test("the reads go to ClickHouse when it is on", { skip }, async () => {
  // A trace only ClickHouse has: a read of Postgres cannot count it.
  await ch.telemetry.client.insert({
    table: "traces",
    values: [
      {
        project_id: PROJECT,
        trace_id: "only-in-clickhouse",
        started_at: "2026-11-02 10:00:00.000000",
        updated_at: "2026-11-02 10:05:00.000000",
        version: 1,
      },
    ],
    format: "JSONEachRow",
  });
  try {
    const count = metricQuery("trace_count", "count");
    const pg = await withTelemetryReads("postgres", () =>
      runQuery(PROJECT, count, SCOPE, database.db),
    );
    const fromCh = await withTelemetryReads("clickhouse", () =>
      runQuery(PROJECT, count, SCOPE, database.db),
    );
    assert.equal(
      (fromCh as { series: { total: number }[] }).series[0].total,
      (pg as { series: { total: number }[] }).series[0].total + 1,
    );
  } finally {
    await ch.telemetry.client.command({
      query: "ALTER TABLE traces DELETE WHERE trace_id = 'only-in-clickhouse'",
      clickhouse_settings: { mutations_sync: "1" },
    });
  }
});

async function same(query: Query, scope: QueryScope): Promise<void> {
  const read = () => runQuery(PROJECT, query, scope, database.db);
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", read);
  assert.deepEqual(normal(fromCh), normal(pg), `${JSON.stringify(query)} ${JSON.stringify(scope)}`);
}

/** Floats to 9 significant digits: the stores add numbers in another order. */
function normal(value: unknown): unknown {
  if (typeof value === "number")
    return Number.isInteger(value) ? value : Number(value.toPrecision(9));
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normal);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normal(item)]));
  return value;
}

/**
 * Traces of nested calls, places and people, in the window: a tool inside a tool, a provider's
 * model call inside the framework's, an MCP client around its server, skills, and users and
 * sessions on the summaries. Then places on the parity traces.
 */
async function seedSteps(db: Awaited<ReturnType<typeof traceDatabase>>): Promise<void> {
  const llm = (model: string) => ({ model, spanClass: "llm_call" });
  await db.seed([
    {
      id: "s1",
      startedAt: "2026-11-02T13:00:00Z",
      root: { serviceName: "api", agentKey: "planner" },
      spans: [
        { ...llm("model-a"), agentKey: "planner" },
        { ...llm(" model-a "), parentSpanId: "s1-0" },
        { tool: "outer" },
        { tool: "inner", parentSpanId: "s1-2", statusCode: 2 },
        { name: "tools/call", mcpServer: "files" },
        { name: "tools/call", mcpServer: "files", parentSpanId: "s1-4" },
        { skill: "triage" },
        { skill: " refund ", agentKey: "helper" },
      ],
    },
    {
      id: "s2",
      startedAt: "2026-11-03T14:00:00Z",
      root: { serviceName: "worker" },
      spans: [
        { tool: "search", agentKey: "helper" },
        {
          name: "chat model-c",
          spanClass: "tool",
          attributes: { "gen_ai.tool.name": "tool.lookup" },
        },
        { ...llm("model-c"), statusCode: 2, durationMs: 40 },
        { skill: "triage", after: 1 },
        { tool: "inner", after: 1 },
      ],
    },
  ]);
  await db.client.exec(`
    update otel_trace_summaries set geo_country = 'US', geo_region = 'US-CA' where trace_id in ('t1', 's1');
    update otel_trace_summaries set geo_country = 'US', geo_region = 'US-NY' where trace_id = 't2';
    update otel_trace_summaries set geo_country = 'DE', geo_region = 'DE-BE' where trace_id = 't3';
    update otel_trace_summaries set geo_country = 'US' where trace_id = 't4';
    update otel_trace_summaries set end_user_id = 'u1', session_id = 'c1' where trace_id in ('t1', 't2', 's1');
    update otel_trace_summaries set end_user_id = 'u2' where trace_id = 't3';
    update otel_trace_summaries set updated_at = started_at + interval '5 minutes' where trace_id in ('s1', 's2');
  `);
}
