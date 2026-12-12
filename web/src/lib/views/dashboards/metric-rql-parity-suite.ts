import assert from "node:assert/strict";
import { after, before, describe, mock, test } from "node:test";
import {
  type Aggregation,
  type Bucket,
  type Dimension,
  type MetricQuery,
  metricQuery,
  QUERY_VERSION,
  type SqlQuery,
} from "@/lib/contracts/query";
import {
  METRICS,
  type MetricDefinition,
  nothingIsZero,
  type QueryScope,
} from "@/lib/synthesis/metrics/catalog";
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
  seedMetricParity,
  traceDatabase,
} from "@/lib/synthesis/metrics/trace-fixture";
import { createPgRqlExecutor } from "@/lib/synthesis/rql/adapters/pg-executor";
import { inProcessAstParser } from "@/lib/synthesis/rql/adapters/pgsql-ast-parser";
import { RQL_VERSION } from "@/lib/synthesis/rql/compile";
import type { RqlExecutor } from "@/lib/synthesis/rql/ports/executor";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { createRqlGate } from "@/lib/synthesis/rql/run";
import { pglitePoolOf } from "@/lib/synthesis/rql/tests/test-support";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import { evaluationWindow, nextState } from "@/lib/views/alerts/domain";
import { metricAsRql } from "@/lib/views/dashboards/metric-rql";
import { sqlAsMetric } from "@/lib/views/dashboards/sql-chart";
import type { MetricChartKind } from "@/lib/views/dashboards/types";
import { formOf } from "@/lib/views/dashboards/widget";
import "@/lib/views/scorers/metrics";
import { shareOfFile } from "./parity-files";

/**
 * Every metric of the form is RQL: for each measure, aggregation, group-by, bucket and filter
 * that the form offers, the form compiler and the text of `metricAsRql` give the same numbers on
 * one fixture (`seedMetricParity`), drawn as the console draws them (`sqlAsMetric`), also under
 * a page filter. A cell is one widget under one page filter. The alert part reads by known time,
 * as a metric rule does, with late traces and an empty window.
 *
 * The form side reads Postgres. The RQL side runs on the engine the test file gives: Postgres (the
 * files of `POSTGRES_FILES`, each with a share of the matrix), or ClickHouse after the backfill of
 * the fixture (`metric-rql-parity-clickhouse.integration.test.ts`, the whole matrix).
 */

export type TraceDatabase = Awaited<ReturnType<typeof traceDatabase>>;

/** The RQL side of the suite: its executor over the seeded fixture, and how to close it. */
export interface ParityEngine {
  name: string;
  skip?: string | false;
  open(database: TraceDatabase): Promise<{ executor: RqlExecutor; close(): Promise<void> }>;
}

/** One process of CI needs more than a minute for the whole matrix on Postgres. */
const POSTGRES_FILES = [
  "metric-rql-parity.integration.test.ts",
  "metric-rql-parity-2.integration.test.ts",
  "metric-rql-parity-3.integration.test.ts",
];

/** The Postgres engine: the RQL pool over the fixture's own database. */
const POSTGRES_PARITY_ENGINE: ParityEngine = {
  name: "postgres",
  async open(database) {
    return { executor: createPgRqlExecutor(pglitePoolOf(database.client)), close: async () => {} };
  },
};

type Shape = Bucket | "total";
/** A measure with one of its aggregations. */
type Measure = [MetricDefinition, Aggregation];
interface Cell {
  query: MetricQuery;
  shape: Shape;
  page: TraceFilter;
}

/** Each filter part of the form, alone, and a clause. A scorer limit for the scorer metrics. */
const FILTERS: [string, MetricQuery["filters"]][] = [
  ["models", { models: ["model-b"] }],
  ["tools", { tools: ["read", "search"] }],
  ["agents", { agents: ["helper"] }],
  ["services", { services: ["worker"] }],
  ["environments", { environments: ["prod"] }],
  ["mcp servers", { mcpServers: ["files"] }],
  ["status failed", { status: "failed" }],
  ["status ok", { status: "ok" }],
  ["min cost", { minCostUsd: 0.005 }],
  ["min tokens", { minTokens: 100 }],
  ["a clause", { environments: ["prod"], and: [{ models: ["model-a"] }] }],
];

/** Page filters of a dashboard or of Explore. */
const PAGE_FILTERS: [string, TraceFilter][] = [
  ["environments=[prod]", { environments: ["prod"] }],
  [
    "a model, a service and a minimum of tokens",
    { models: ["model-a"], services: ["worker"], minTokens: 100 },
  ],
  ["a clause on lists and a status", { status: "failed", and: [{ tools: ["read", "search"] }] }],
  [
    "a model the widget groups by",
    { models: ["model-a"], and: [{ agents: ["helper", "planner"] }] },
  ],
];

const MATRIX: readonly Measure[] = METRICS.flatMap((metric) =>
  metric.aggregations.map((aggregation): Measure => [metric, aggregation]),
);

let database: TraceDatabase;
let cells = 0;

/** The share of `file` (its `import.meta.filename`) of the matrix, with RQL on Postgres. */
export function postgresParitySuite(file: string): void {
  metricRqlParitySuite(POSTGRES_PARITY_ENGINE, shareOfFile(MATRIX, POSTGRES_FILES, file));
  // The executor stops a run on `Date`, 2 seconds for an alert rule: a held machine passes no time here.
  before(() => mock.timers.enable({ apis: ["Date"] }));
}

export function metricRqlParitySuite(engine: ParityEngine, share = MATRIX): void {
  if (engine.skip) {
    test(`metric and RQL parity on ${engine.name}`, { skip: engine.skip }, () => {});
    return;
  }
  let close = async () => {};
  before(async () => {
    database = await traceDatabase();
    await seedMetricParity(database);
    const opened = await engine.open(database);
    close = opened.close;
    metricSeams.sql = sqlQueryRunner({
      run: { executor: opened.executor, gate: createRqlGate(), observe: async () => {} },
      alertGate: createRqlGate(),
      // The suite compiles about 3,600 texts in one project. The worker pool counts their wall time
      // against the project's parse time per minute, and stops a text at a deadline: a busy machine
      // passes both. Those limits have their own tests (`parse-budget.test.ts`,
      // `parse-bound.test.ts`); here they are not a difference of numbers.
      parser: inProcessAstParser,
    });
  });

  after(async () => {
    await close();
    await database.client.close();
  });

  matrix(share);
}

function matrix(share: readonly Measure[]): void {
  for (const [metric, aggregation] of share)
    describe(`${metric.id} ${aggregation}`, () => {
      test("every group-by and bucket", async () => {
        await expectSame(
          groupings(metric).flatMap((dimensions) =>
            shapes(metric).map((shape) => cell(metric, aggregation, dimensions, shape)),
          ),
        );
      });

      if (metric.filterable)
        test("every filter, alone and grouped", async () => {
          const filters: [string, MetricQuery["filters"]][] = [
            ...FILTERS,
            ...(metric.source === "scores"
              ? [
                  ["one scorer", { scorer: { id: PARITY_SCORERS.polite } }] as [
                    string,
                    MetricQuery["filters"],
                  ],
                ]
              : []),
          ];
          await expectSame(
            filters.flatMap(([, filters]) =>
              [[], ["model"], ["service"]].flatMap((dimensions) =>
                shapes(metric).map((shape) =>
                  cell(metric, aggregation, dimensions as Dimension[], shape, filters),
                ),
              ),
            ),
          );
        });

      test("every page filter", async () => {
        await expectSame(
          PAGE_FILTERS.flatMap(([, page]) =>
            [[], ...(metric.dimensions.includes("model") ? [["model"]] : [])].flatMap(
              (dimensions) =>
                shapes(metric).map((shape) => ({
                  ...cell(metric, aggregation, dimensions as Dimension[], shape, {
                    // The widget's own filter of a list, under a page filter of it too.
                    ...(metric.filterable ? { agents: ["helper"] } : {}),
                  }),
                  page,
                })),
            ),
          ),
        );
      });
    });

  describe("an alert rule reads the same value as RQL, by known time", () => {
    const windows: [string, QueryScope][] = [
      ["an hour with a trace known late", evaluationWindow(60, new Date("2026-11-02T12:30:00Z"))],
      [
        "a day with a trace and a score known after the dashboard's range",
        evaluationWindow(1440, new Date("2026-11-05T03:00:00Z")),
      ],
      ["an empty window", evaluationWindow(60, new Date("2026-11-01T12:00:00Z"))],
    ];
    for (const [name, window] of windows)
      test(name, async () => {
        const failures: string[] = [];
        const empty = name === "an empty window";
        for (const [metric, aggregation] of share) {
          const query = metricQuery(metric.id, aggregation);
          const form = await runQuery(PROJECT, query, window, database.db);
          const text = metricAsRql(formOf(query), "number", "hour");
          const rql = await runRql(text, { ...window, purpose: "alert" });
          const value = rql.rows[0]?.[0];
          const expected = form.series[0].total;
          if (empty) assert.equal(expected, nothingIsZero(aggregation) ? 0 : null, metric.id);
          const actual = typeof value === "number" ? value : null;
          if (round(expected) !== round(actual))
            failures.push(`${metric.id} ${aggregation}: form ${expected}, RQL ${value}\n${text}`);
          // The same fire and resolve decision, with a threshold on each side of the value.
          for (const threshold of [Math.max(0, (expected ?? 0) - 0.001), (expected ?? 0) + 0.001])
            for (const operator of ["above", "below"] as const)
              for (const current of [
                { state: "ok", firing: false },
                { state: "alerting", firing: true },
              ] as const) {
                const decide = (measured: number | null) =>
                  nextState(current, { operator, threshold }, { value: measured });
                if (JSON.stringify(decide(expected)) !== JSON.stringify(decide(actual)))
                  failures.push(`${metric.id} ${aggregation}: ${operator} ${threshold} differs`);
              }
          cells += 1;
        }
        assert.deepEqual(failures, []);
      });

    test("the late trace is counted in the window it became known in, not the one it started in", async () => {
      const query = metricQuery("trace_count", "count");
      const text = metricAsRql(formOf(query), "number", "hour");
      const known = evaluationWindow(60, new Date("2026-11-02T12:30:00Z"));
      const rql = await runRql(text, { ...known, purpose: "alert" });
      // t6 started on 10-31 and became known at 12:00 on 11-02.
      assert.deepEqual(rql.rows, [[1]]);
    });
  });

  test("the parity suite covers its share of the matrix", () => {
    // biome-ignore lint/suspicious/noConsole: the suite names its size in the test log
    console.log(
      `metric and RQL parity: ${cells} cells, ${share.length} of ${MATRIX.length} measures`,
    );
    assert.ok(cells > 1000, `${cells} cells`);
  });
}

function cell(
  metric: MetricDefinition,
  aggregation: Aggregation,
  dimensions: Dimension[],
  shape: Shape,
  filters: MetricQuery["filters"] = {},
): Cell {
  const kept = dimensions.filter((dimension) => metric.dimensions.includes(dimension));
  return {
    query: metricQuery(metric.id, aggregation, {
      dimensions: kept,
      filters: metric.filterable ? filters : {},
      ...(shape === "total" ? {} : { bucket: shape }),
    }),
    shape,
    page: {},
  };
}

/** No group-by, each dimension, and each pair of them. */
function groupings(metric: MetricDefinition): Dimension[][] {
  const { dimensions } = metric;
  return [
    [],
    ...dimensions.map((dimension) => [dimension]),
    ...dimensions.flatMap((first, index) =>
      dimensions.slice(index + 1).map((second) => [first, second]),
    ),
  ];
}

function shapes(metric: MetricDefinition): Shape[] {
  return [...metric.buckets, "total"];
}

/** Runs each cell both ways and fails with every cell that differs. */
async function expectSame(list: readonly Cell[]): Promise<void> {
  const failures: string[] = [];
  for (const { query, shape, page } of list) {
    const scope: QueryScope = { ...PARITY_WINDOW, filter: page };
    const chart: MetricChartKind =
      shape !== "total" ? "line" : query.dimensions.length > 0 ? "table" : "number";
    const text = metricAsRql(formOf(query), chart, shape === "total" ? "hour" : shape);
    const form = await runQuery(PROJECT, query, scope, database.db);
    const rql = await runRql(text, scope);
    const expected = formValues(form, shape);
    const actual = rqlValues(rql, query, shape);
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      failures.push(
        `${JSON.stringify({ query: { ...query, version: undefined, kind: undefined }, shape, page })}\nform ${JSON.stringify(expected)}\nRQL  ${JSON.stringify(actual)}\n${text}`,
      );
    cells += 1;
  }
  assert.deepEqual(failures, []);
}

/** Runs an RQL text in the fixture's project. */
const runRql = (text: string, scope: QueryScope): Promise<SqlResult> =>
  runQuery(PROJECT, sqlQuery(text), scope, database.db);

/** The form's numbers by group: each bucket for a series, the total for a number or a table. */
function formValues(result: MetricResult, shape: Shape): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const { groups, total, values: series } of result.series) {
    const key = groups
      .flatMap(({ value, label }) => (label ? [value, label] : [value]))
      .join(" | ");
    values[key] = shape === "total" ? round(total) : series.map(round);
  }
  return sorted(values);
}

/** The text's numbers by group, as the console draws them. */
function rqlValues(result: SqlResult, query: MetricQuery, shape: Shape): Record<string, unknown> {
  const [{ aggregation }] = query.measures;
  if (shape !== "total") {
    const drawn = sqlAsMetric(result, {
      window: PARITY_WINDOW,
      bucket: shape,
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
  const values: Record<string, unknown> = {};
  for (const row of result.rows) {
    const value = row[row.length - 1];
    values[row.slice(0, -1).map(String).join(" | ")] = round(
      typeof value === "number" ? value : null,
    );
  }
  // No group-by gives one row, as the form gives one series.
  return sorted(values);
}

function sqlQuery(text: string): SqlQuery {
  return { version: QUERY_VERSION, kind: "sql", text, rqlVersion: RQL_VERSION };
}

function sorted(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function round(value: number | null): number | null {
  return value === null ? null : Math.round(value * 1e9) / 1e9;
}
