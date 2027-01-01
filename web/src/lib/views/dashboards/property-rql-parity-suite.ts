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
import { mergeTestClickHouseParts } from "@/lib/platform/clickhouse/test-support";
import { writeClickHouse } from "@/lib/platform/clickhouse/write";
import { nothingIsZero, type QueryScope } from "@/lib/synthesis/metrics/catalog";
import {
  type MetricResult,
  metricSeams,
  runQuery,
  type SqlResult,
} from "@/lib/synthesis/metrics/query";
import {
  PARITY_SCORERS,
  PARITY_WINDOW,
  PROJECT,
  traceDatabase,
} from "@/lib/synthesis/metrics/test-support";
import { RQL_VERSION } from "@/lib/synthesis/rql/compile";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { createRqlGate } from "@/lib/synthesis/rql/run";
import {
  createProcessRqlClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import { metricAsRql } from "@/lib/views/dashboards/metric-rql";
import { sqlAsMetric } from "@/lib/views/dashboards/sql-chart";
import { formOf } from "@/lib/views/dashboards/widget";
import { scorersReader } from "@/lib/views/scorers/clickhouse-write";
import "@/lib/views/scorers/metrics";
import { shareOfFile } from "./parity-files";
import { seedPropertyParity } from "./property-rql-parity-fixture";

/**
 * A trace property in the metric form (RTL-396): a filter and a group-by of the form give the
 * numbers of the RQL a person writes by hand, and of the form compiler, on one fixture in the
 * ClickHouse database of the test process (RQL runs as its user of RQL). The properties are on the summaries of the parity fixture: organization (standard,
 * indexed), plan (the project's own, indexed) and tenant (detected, not indexed).
 *
 * This module seeds the fixture for each file that imports it, and holds the matrix, which the
 * files of `FILES` share.
 */

const FILES = [
  "property-rql-parity.integration.test.ts",
  "property-rql-parity-matrix.integration.test.ts",
  "property-rql-parity-matrix-2.integration.test.ts",
];

const MEASURES: readonly [MeasureId, Aggregation][] = [
  ["trace_count", "count"],
  ["error_rate", "rate"],
  ["latency", "p95"],
  ["cost", "sum"],
  ["scorer_count", "count"],
  ["scorer_pass_rate", "rate"],
];

export let database: Awaited<ReturnType<typeof traceDatabase>>;
let ch: RqlTestClickHouse | undefined;

before(async () => {
  database = await traceDatabase();
  await seedPropertyParity(database);
  // The scorers the fixture writes in Postgres reach ClickHouse as the scorer store writes them.
  for (const scorerId of Object.values(PARITY_SCORERS))
    await writeClickHouse(database.db as never, scorersReader, [
      { projectId: PROJECT, key: scorerId },
    ]);
  await mergeTestClickHouseParts();
  ch = await createProcessRqlClickHouse();
  metricSeams.sql = sqlQueryRunner({
    run: {
      executor: ch.executor,
      gate: createRqlGate(),
      observe: async () => {},
    },
    alertGate: createRqlGate(),
    properties: (projectId) => loadStoredPropertyNames(projectId, database.db),
  });
});

after(async () => {
  await ch?.drop();
  await database.client.close();
});

/** The share of `file` (its `import.meta.filename`) of the matrix. */
export function propertyParityMatrix(file: string): void {
  const share = shareOfFile(MEASURES, FILES, file);
  for (const [measure, aggregation] of share)
    test(`the form compiler and the text of the form agree for ${measure} ${aggregation}, every group-by, filter and page filter`, async () => {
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
              const [form, rql] = await Promise.all([
                runQuery(PROJECT, query, scope, database.db),
                runQuery(PROJECT, sqlQuery(text), { ...scope, content: "allowed" }, database.db),
              ]);
              const expected = formValues(form, shape);
              const actual = rqlValues(rql, aggregation, shape);
              if (JSON.stringify(actual) !== JSON.stringify(expected))
                failures.push(
                  `${JSON.stringify({ measure, dimensions, filter, page, shape })}\nform ${JSON.stringify(expected)}\nRQL  ${JSON.stringify(actual)}\n${text}`,
                );
              cells += 1;
            }
      assert.deepEqual(failures, []);
      assert.ok(cells >= 300, `${cells} cells`);
      // biome-ignore lint/suspicious/noConsole: the suite names its size in the test log
      console.log(`property and RQL parity: ${cells} cells of ${measure} ${aggregation}`);
    });
}

/** The rows of an RQL text: the second column by the first one. */
export async function rows(text: string): Promise<Record<string, unknown>> {
  const result = await runQuery(
    PROJECT,
    sqlQuery(text),
    { ...PARITY_WINDOW, content: "allowed" },
    database.db,
  );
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
