import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { loadStoredPropertyNames } from "@/lib/ingest/properties/store";
import { tableSummary } from "@/lib/mcp/operations/monitoring/results";
import type { getDb } from "@/lib/platform/db/client";
import type { SqlScope } from "@/lib/synthesis/metrics/catalog";
import { metricSeams, type SqlResult } from "@/lib/synthesis/metrics/query";
import { ORG, PROJECT, traceDatabase } from "@/lib/synthesis/metrics/test-support";
import { inProcessAstParser } from "@/lib/synthesis/rql/adapters/pgsql-ast-parser";
import { compileRql, RQL_LIMITS } from "@/lib/synthesis/rql/compile";
import type { RqlExecution, RqlExecutor } from "@/lib/synthesis/rql/ports/executor";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { createRqlGate, createRqlPlaces, RQL_POOL_PLACES } from "@/lib/synthesis/rql/run";
import {
  createProcessRqlClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { idle } from "@/lib/synthesis/rql/tests/test-support";
import { evaluateAlerts } from "@/lib/views/alerts/evaluate";
import { alertFormQuery } from "@/lib/views/alerts/parse-rule";
import { measureSqlValue } from "@/lib/views/alerts/sql-value";
import * as alerts from "@/lib/views/alerts/store";
import { loadWidget, loadWidgets } from "@/lib/views/dashboards/data";
import { metricAsRql } from "@/lib/views/dashboards/metric-rql";
import { sqlAsMetric, sqlResultNotes } from "@/lib/views/dashboards/sql-chart";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";

/**
 * The major findings of the review of RQL in Explore, dashboards and alerts: each as the case that
 * showed it. Every query runs on ClickHouse through the RQL path; a held executor stands for a slow one.
 * No limit of the product counts the time of the machine here: the clock (`Date`) stands still unless
 * a test moves it, and the texts are parsed in this process with no deadline.
 */

const OTHER = "33333333-3333-4333-8333-333333333333";
const DAY_MS = 86_400_000;
const NOW = new Date("2026-11-24T12:00:00Z");
const SCOPE: SqlScope = {
  content: "allowed",
  since: new Date(NOW.getTime() - DAY_MS),
  until: NOW,
};
type Db = ReturnType<typeof getDb>;

let database: Awaited<ReturnType<typeof traceDatabase>>;
let real: RqlExecutor;
let ch: RqlTestClickHouse;

before(async () => {
  database = await traceDatabase();
  await database.client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${OTHER}', '${ORG}', 'Other', 'other')`,
  );
  const traces = [];
  // One trace an hour for 60 days, with a wide attribute.
  for (let hour = 0; hour < 60 * 24; hour++)
    traces.push({
      id: `t${hour}`,
      startedAt: new Date(NOW.getTime() - (hour + 1) * 3_600_000).toISOString(),
      root: { durationMs: 100, serviceName: "api", attributes: { big: "x".repeat(3000) } },
    });
  await database.seed(traces);
  ch = await createProcessRqlClickHouse();
  real = ch.executor;
  useExecutor(real);
  // The clock stands still; `setTimeout` stays real, as the ClickHouse client needs it.
  mock.timers.enable({ apis: ["Date"], now: NOW });
});
after(async () => {
  mock.timers.reset();
  await ch.drop();
  await database.client.close();
});

function useExecutor(executor: RqlExecutor, alertGate = createRqlGate(1)) {
  metricSeams.sql = sqlQueryRunner({
    run: {
      executor,
      gate: createRqlGate(RQL_LIMITS.parallelConsoleQueriesPerProject),
      places: createRqlPlaces(RQL_POOL_PLACES),
      organizationOf: async () => ORG,
      observe: async () => {},
    },
    alertGate,
    properties,
    parser: inProcessAstParser,
  });
}

/** The project's trace properties from Postgres: a text that names `attributes` reads them. */
const properties = (projectId: string) => loadStoredPropertyNames(projectId, database.db);

/** An executor that answers once `release` is called: the reads it holds (`reads`) wait for it. */
function held() {
  const reads: RqlExecution[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const executor: RqlExecutor = {
    execute: async (run) => {
      reads.push(run);
      await gate;
      return real.execute(run);
    },
  };
  return { executor, release, reads };
}

const sqlWidget = (text: string) => ({
  title: "",
  chart: "table" as const,
  query: sqlWidgetQuery(text),
});
const db = () => database.db as never;

test("major 1: project B's rule evaluates in the same tick while project A has 20 slow rules", async () => {
  const slow: RqlExecutor = {
    execute: async (run) => {
      mock.timers.tick(100);
      return real.execute(run);
    },
  };
  useExecutor(slow);
  try {
    const store = database.db as unknown as Db;
    const base = {
      operator: "above" as const,
      threshold: 1,
      windowMinutes: 5 as const,
      destinationIds: [],
    };
    for (let i = 0; i < 20; i++)
      await alerts.createAlertRule(
        PROJECT,
        { ...base, name: `slow ${i}`, query: sqlWidgetQuery("select count(*) from traces") },
        "u",
        store,
      );
    const victim = await alerts.createAlertRule(
      OTHER,
      {
        ...base,
        name: "victim",
        query: alertFormQuery(formOf(metricQuery("trace_count", "count"))),
      },
      "u",
      store,
    );
    assert.ok(victim);
    const tick = new Date(NOW.getTime() + 60_000);
    await database.client.query("update alert_rules set last_evaluated_at = $1", [NOW]);
    // B's rule is the last due: before the fix it waited behind every rule of A.
    await database.client.query("update alert_rules set last_evaluated_at = $1 where id = $2", [
      new Date(NOW.getTime() + 1),
      victim,
    ]);
    // A's 20 rules take 2,000 ms one after another, more than the tick's budget: B runs because A
    // stops at its own budget.
    const result = await evaluateAlerts(
      { now: () => tick, timeBudgetMs: 1_500, projectBudgetMs: 200 },
      store,
    );
    assert.equal(result.evaluated, 3, "2 rules of A, of 100 ms each, and the rule of B");
    const [row] = (
      await database.client.query<{ last_evaluated_at: Date }>(
        "select last_evaluated_at from alert_rules where id = $1",
        [victim],
      )
    ).rows;
    assert.equal(new Date(row.last_evaluated_at).getTime(), tick.getTime());
    await database.client.exec("delete from alert_rules");
  } finally {
    useExecutor(real);
  }
});

test("major 2: two readers load a dashboard of 6 sql widgets with no refused widget, and an alert reads meanwhile", async () => {
  const { executor, release, reads } = held();
  useExecutor(executor);
  try {
    const widgets = Array.from({ length: 6 }, () => sqlWidget("select count(*) from traces"));
    const load = () =>
      loadWidgets(PROJECT, widgets, SCOPE, (project, widget, scope) =>
        loadWidget(project, widget, scope, db()),
      );
    const first = load();
    const second = load();
    const alert = measureSqlValue(PROJECT, sqlWidgetQuery("select count(*) from traces"), SCOPE, {
      reserved: true,
    });
    // The dashboards hold every place of their path, and the alert reads next to them.
    await idle();
    assert.equal(reads.length, RQL_LIMITS.parallelConsoleQueriesPerProject + 1);
    release();
    const results = [...(await first), ...(await second)];
    assert.deepEqual(
      results.map((result) => result?.kind),
      Array.from({ length: 12 }, () => "sql"),
    );
    assert.deepEqual(await alert, { value: 24 });
  } finally {
    useExecutor(real);
  }
});

test("major 3: a metric has its text on any range: a console run reads up to 372 days", () => {
  assert.match(
    metricAsRql(formOf(metricQuery("trace_count", "count")), "line", "day"),
    /from traces/,
  );
  assert.equal(RQL_LIMITS.consoleMaxWindowDays, 372);
});

test("a stored sql widget on a 3 month range reads the whole range, as a metric widget does", async () => {
  const scope: SqlScope = {
    content: "allowed",
    since: new Date(NOW.getTime() - 90 * DAY_MS),
    until: NOW,
  };
  const result = await loadWidget(PROJECT, sqlWidget("select count(*) from traces"), scope, db());
  assert.equal(result?.kind, "sql");
  // The fixture has 60 days of traces: all of them, not the last 30 days.
  assert.deepEqual((result as SqlResult).rows, [[60 * 24]]);
  assert.deepEqual(sqlResultNotes(result as SqlResult), []);
});

test("major 4: a truncated result drawn as a chart still says it is truncated", () => {
  const result: SqlResult = {
    kind: "sql",
    columns: [
      { name: "bucket", type: "timestamp" },
      { name: "value", type: "integer" },
    ],
    rows: [["2026-11-02T09:00:00.000Z", 1]],
    truncated: true,
  };
  assert.ok(sqlAsMetric(result), "drawn as a chart");
  assert.match(sqlResultNotes(result).join(" "), /Truncated/);
  assert.deepEqual(sqlResultNotes({ ...result, truncated: false }), []);
});

test("major 4: the text of a metric keeps the newest buckets when the rows pass the cap", () => {
  const rql = metricAsRql(
    formOf(metricQuery("trace_count", "count", { dimensions: ["service"], bucket: "hour" })),
    "line",
    "hour",
  );
  assert.match(rql, /order by bucket desc/);
});

test("major 5: a metric's RQL has no difference to warn of: a sum of nothing is 0", () => {
  // The other difference, a late trace, is gone too: a rule reads by known time
  // (`metric-rql-parity-suite.ts` compares both on late traces and an empty window).
  const { text } = alertFormQuery(formOf(metricQuery("cost", "sum")));
  assert.match(text, /coalesce\(sum\(/);
  assert.match(text, /, 0\)/);
});

test("major 6: a dashboard of wide sql widgets stays under the result cap of each widget", async () => {
  const wide = sqlWidget(
    `select ${Array.from({ length: 10 }, () => "attributes").join(", ")} from events limit 1000`,
  );
  const results = await loadWidgets(
    PROJECT,
    Array.from({ length: 6 }, () => wide),
    { since: new Date(NOW.getTime() - 30 * DAY_MS), until: NOW, content: "allowed" },
    (project, widget, scope) => loadWidget(project, widget, scope, db()),
  );
  for (const result of results) {
    assert.equal(result?.kind, "sql");
    const sql = result as SqlResult;
    assert.ok(Buffer.byteLength(JSON.stringify(sql.rows)) <= RQL_LIMITS.maxResultBytes);
    assert.equal(sql.truncated, true);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(results)) <= 6 * (RQL_LIMITS.maxResultBytes + 10_000));
});

test("minor: the text of a metric prints a filter number RQL can read", async () => {
  for (const value of [1e-7, 1e21, 0.1 + 0.2]) {
    const rql = metricAsRql(
      formOf(metricQuery("trace_count", "count", { filters: { minCostUsd: value } })),
      "number",
      "hour",
    );
    assert.ok((await compileRql(rql, { now: NOW, content: "allowed" })).ok, rql);
  }
});

test("minor: a context metric gives its text, not a refusal", () => {
  const rql = metricAsRql(formOf(metricQuery("context_tokens", "avg")), "number", "hour");
  assert.match(rql, /from prompts/);
  assert.doesNotMatch(rql, /rate\(/);
});

test("minor: an output name over maxAliasChars is refused", async () => {
  const name = (n: number) => `"${"n".repeat(n)}"`;
  assert.ok(
    (
      await compileRql(`select count(*) as ${name(RQL_LIMITS.maxAliasChars)} from traces`, {
        now: NOW,
        content: "allowed",
      })
    ).ok,
  );
  const long = await compileRql(`select count(*) as ${name(500)} from traces`, {
    now: NOW,
    content: "allowed",
  });
  assert.ok(!long.ok);
  assert.match(long.error.message, new RegExp(`at most ${RQL_LIMITS.maxAliasChars}`));
});

test("an alert preview reads on the interactive path: a full alert gate never refuses it", async () => {
  const alertGate = createRqlGate(1);
  const held = alertGate.enter(PROJECT);
  assert.ok(held, "the evaluator holds the one alert place of the project");
  useExecutor(real, alertGate);
  try {
    const preview = await measureSqlValue(
      PROJECT,
      sqlWidgetQuery("select count(*) from traces"),
      SCOPE,
    );
    assert.deepEqual(preview, { value: 24 });
  } finally {
    held();
    useExecutor(real);
  }
});

test("MCP says the notes of an sql result as the console does", () => {
  const result: SqlResult = {
    kind: "sql",
    columns: [{ name: "traces", type: "integer" }],
    rows: [[1]],
    truncated: true,
  };
  const summary = tableSummary(result);
  for (const note of sqlResultNotes(result))
    assert.ok(summary.includes(note), `${summary}\n${note}`);
});
