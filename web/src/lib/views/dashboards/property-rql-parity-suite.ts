import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  type Aggregation,
  type MeasureId,
  type MetricDimension,
  type MetricQuery,
  metricQuery,
  QUERY_VERSION,
  type SqlQuery,
} from "@/lib/contracts/query";
import { loadStoredPropertyNames } from "@/lib/ingest/properties/store";
import { nothingIsZero, type QueryScope } from "@/lib/synthesis/metrics/catalog";
import {
  type MetricResult,
  metricSeams,
  runQuery,
  type SqlResult,
} from "@/lib/synthesis/metrics/query";
import {
  OTHER_PROJECT,
  PARITY_WINDOW,
  PROJECT,
  seedMetricParity,
  traceDatabase,
} from "@/lib/synthesis/metrics/trace-fixture";
import { createPgRqlExecutor } from "@/lib/synthesis/rql/adapters/pg-executor";
import { RQL_VERSION } from "@/lib/synthesis/rql/compile";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { createRqlGate } from "@/lib/synthesis/rql/run";
import { pglitePoolOf } from "@/lib/synthesis/rql/tests/test-support";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import { metricAsRql } from "@/lib/views/dashboards/metric-rql";
import { sqlAsMetric } from "@/lib/views/dashboards/sql-chart";
import { formOf } from "@/lib/views/dashboards/widget";
import "@/lib/views/scorers/metrics";
import { shareOfFile } from "./parity-files";

/**
 * A trace property in the metric form (RTL-396): a filter and a group-by of the form give the
 * numbers of the RQL a person writes by hand, and of the form compiler, on one fixture in Postgres
 * (PGlite). The properties are on the summaries of the parity fixture: organization (standard,
 * indexed), plan (the project's own, indexed) and tenant (detected, not indexed).
 *
 * This module seeds the fixture for each file that imports it, and holds the matrix, which the
 * files of `FILES` share.
 */

const FILES = [
  "property-rql-parity.integration.test.ts",
  "property-rql-parity-matrix.integration.test.ts",
];

const MEASURES: readonly [MeasureId, Aggregation][] = [
  ["trace_count", "count"],
  ["error_rate", "rate"],
  ["latency", "p95"],
  ["cost", "sum"],
  ["scorer_count", "count"],
  ["scorer_pass_rate", "rate"],
];

const PROPERTIES: Record<string, Record<string, string>> = {
  t1: { organization: "acme", plan: "pro" },
  t2: { organization: "acme", plan: "team" },
  t3: { organization: "globex", plan: "pro" },
  t4: { organization: "globex" },
  t7: { organization: "acme", plan: "pro" },
};

export let database: Awaited<ReturnType<typeof traceDatabase>>;

before(async () => {
  database = await traceDatabase();
  await seedMetricParity(database);
  for (const [traceId, values] of Object.entries(PROPERTIES))
    await database.client.query(
      "update otel_trace_summaries set properties = $1::jsonb where trace_id = $2",
      [JSON.stringify(values), traceId],
    );
  await database.client.exec(`
    update otel_trace_summaries set end_user_id = 'u1', session_id = 's1' where trace_id in ('t1', 't2');
    update otel_trace_summaries set end_user_id = 'u2', session_id = 's2' where trace_id = 't3';
    insert into trace_property_keys (project_id, name, state, source) values
      ('${PROJECT}', 'organization', 'indexed', 'standard'),
      ('${PROJECT}', 'plan', 'indexed', 'user'),
      ('${PROJECT}', 'tenant', 'detected', 'user'),
      ('${PROJECT}', 'user', 'indexed', 'standard');
  `);
  await seedTasks(database.client);
  metricSeams.sql = sqlQueryRunner({
    run: {
      executor: createPgRqlExecutor(pglitePoolOf(database.client)),
      gate: createRqlGate(),
      observe: async () => {},
    },
    alertGate: createRqlGate(),
    properties: (projectId) => loadStoredPropertyNames(projectId, database.db),
  });
});

after(() => database.client.close());

/** The share of `file` (its `import.meta.filename`) of the matrix. */
export function propertyParityMatrix(file: string): void {
  const share = shareOfFile(MEASURES, FILES, file);
  test("the form compiler and the text of the form agree for every measure, group-by, filter and page filter", async () => {
    const groupings: MetricDimension[][] = [
      [],
      [{ property: "organization" }],
      [{ property: "plan" }, "model"],
      ["user"],
      ["session", { property: "plan" }],
      // RTL-397: a trace of two tasks is in both groups.
      ["task"],
      ["task", "model"],
    ];
    const filters: MetricQuery["filters"][] = [
      {},
      { properties: { plan: ["pro"] } },
      {
        properties: { organization: ["acme", "globex"] },
        and: [{ properties: { plan: ["team"] } }],
      },
      { environments: ["prod"], properties: { organization: ["globex"] } },
      // RTL-397: the absence of a property, users and sessions.
      { withoutProperties: ["plan"] },
      { users: ["u1"], and: [{ sessions: ["s1", "s2"] }] },
      { tasks: ["checkout"] },
    ];
    const pages: TraceFilter[] = [
      {},
      { properties: { organization: ["acme"] } },
      { sessions: ["s1", "s2"], withoutProperties: ["organization"] },
      { users: ["u1", "u2"] },
    ];
    const failures: string[] = [];
    let cells = 0;
    for (const [measure, aggregation] of share)
      for (const dimensions of groupings)
        for (const filter of filters)
          for (const page of pages)
            for (const shape of ["day", "total"] as const) {
              const query = metricQuery(measure, aggregation, {
                dimensions,
                filters: filter,
                ...(shape === "day" ? { bucket: "day" } : {}),
              });
              const scope: QueryScope = { ...PARITY_WINDOW, filter: page };
              const chart = shape === "day" ? "line" : dimensions.length > 0 ? "table" : "number";
              const text = metricAsRql(formOf(query), chart, "day");
              const expected = formValues(
                await runQuery(PROJECT, query, scope, database.db),
                shape,
              );
              const actual = rqlValues(
                await runQuery(PROJECT, sqlQuery(text), scope, database.db),
                aggregation,
                shape,
              );
              if (JSON.stringify(actual) !== JSON.stringify(expected))
                failures.push(
                  `${JSON.stringify({ measure, dimensions, filter, page, shape })}\nform ${JSON.stringify(expected)}\nRQL  ${JSON.stringify(actual)}\n${text}`,
                );
              cells += 1;
            }
    assert.deepEqual(failures, []);
    assert.ok(cells >= 400, `${cells} cells`);
    // biome-ignore lint/suspicious/noConsole: the suite names its size in the test log
    console.log(
      `property and RQL parity: ${cells} cells, ${share.length} of ${MEASURES.length} measures`,
    );
  });
}

/**
 * Tasks: t1 runs checkout (its OTLP turn) and refund (one of its events is a step of a runtime
 * turn), t2 runs refund. The other project has a run of checkout on a trace named t3: it is no run
 * of this project's t3.
 */
async function seedTasks(client: Awaited<ReturnType<typeof traceDatabase>>["client"]) {
  const turn = (n: number) => `00000000-0000-4000-8000-00000000010${n}`;
  await client.exec(`
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at, workflow_id) values
      ('${turn(1)}', '${PROJECT}', 's1', 'otlp:t1', 'otlp', 'otlp', 'closed', '2026-11-02T09:10:00Z', '2026-11-02T09:11:00Z', '2026-11-02T09:11:00Z', 'checkout'),
      ('${turn(2)}', '${PROJECT}', 's1', 'inferred:e1', 'inferred', 'runtime', 'closed', '2026-11-02T09:10:00Z', '2026-11-02T09:11:00Z', '2026-11-02T09:11:00Z', 'refund'),
      ('${turn(3)}', '${PROJECT}', 's1', 'otlp:t2', 'otlp', 'otlp', 'closed', '2026-11-02T09:40:00Z', '2026-11-02T09:41:00Z', '2026-11-02T09:41:00Z', 'refund'),
      ('${turn(4)}', '${OTHER_PROJECT}', 's9', 'otlp:t3', 'otlp', 'otlp', 'closed', '2026-11-02T11:00:00Z', '2026-11-02T11:01:00Z', '2026-11-02T11:01:00Z', 'secret');
    insert into trace_events (id, project_id, client_event_id, trace_id, type, schema_version, session_id, occurred_at, payload)
    values ('${turn(5)}', '${PROJECT}', 'task-e1', 't1', 'invoke_start', 1, 's1', '2026-11-02T09:10:30Z', '{}');
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at)
    values ('${turn(2)}', '${PROJECT}', 1, 'invoke', 'invoke_start', '${turn(5)}', '2026-11-02T09:10:30Z', '2026-11-02T09:10:30Z');
  `);
}

/** The rows of an RQL text: the second column by the first one. */
export async function rows(text: string): Promise<Record<string, unknown>> {
  const result = await runQuery(PROJECT, sqlQuery(text), PARITY_WINDOW, database.db);
  return Object.fromEntries(result.rows.map((row) => [String(row[0]), round(row[1])]));
}

function formValues(result: MetricResult, shape: "day" | "total"): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const { groups, total, values: series } of result.series)
    values[groups.map(({ value }) => value).join(" | ")] =
      shape === "total" ? round(total) : series.map(round);
  return sorted(values);
}

function rqlValues(
  result: SqlResult,
  aggregation: Aggregation,
  shape: "day" | "total",
): Record<string, unknown> {
  if (shape === "day") {
    const drawn = sqlAsMetric(result, {
      window: PARITY_WINDOW,
      bucket: "day",
      nothing: nothingIsZero(aggregation) ? 0 : null,
    });
    assert.ok(drawn, "drawn as a chart");
    return sorted(
      Object.fromEntries(
        drawn.series.map(({ groups, values }) => [
          groups.map(({ value }) => value).join(" | "),
          values.map(round),
        ]),
      ),
    );
  }
  return sorted(
    Object.fromEntries(
      result.rows.map((row) => [row.slice(0, -1).map(String).join(" | "), round(row.at(-1))]),
    ),
  );
}

export function sqlQuery(text: string): SqlQuery {
  return { version: QUERY_VERSION, kind: "sql", text, rqlVersion: RQL_VERSION };
}

function sorted(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function round(value: unknown): number | null {
  return typeof value === "number" ? Math.round(value * 1e9) / 1e9 : null;
}
