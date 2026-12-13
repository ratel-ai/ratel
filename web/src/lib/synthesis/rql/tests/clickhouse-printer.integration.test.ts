import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import { openClickHouse } from "@/lib/platform/clickhouse/client";
import { CLICKHOUSE_SKIP, testClickHouseSettings } from "@/lib/platform/clickhouse/test-support";
import { compileRql, type RqlPageFilter } from "../compile";
import {
  CLICKHOUSE_RQL_SETTINGS,
  clickHouseErrorKind,
  clickHouseParams,
  cutCellsClickHouseSql,
  decodeClickHouseRow,
  printClickHouse,
} from "../domain/dialect/clickhouse";
import { shapeRows } from "../domain/result";

/**
 * The ClickHouse printer on a ClickHouse server: each RQL function, the page filter, the totals
 * tables and the cell cut give the rows Postgres gives on the same data (the expected rows here
 * are the Postgres answers). The tables stand in for the views of the database `rql`, with the
 * RQL types; the views themselves are RTL-2167. Skips without `TEST_CLICKHOUSE_URL`.
 */

const NOW = new Date("2026-11-26T00:00:00.000Z");
const WINDOW = { from: new Date("2026-11-25T00:00:00.000Z"), to: NOW };

let client: ClickHouseClient;
let database: string;

const TRACE_COLUMNS = `
  trace_id String, started_at DateTime64(3, 'UTC'), known_at DateTime64(3, 'UTC'),
  duration_ms Float64, has_error Bool, input_tokens Int64, output_tokens Int64, cost_usd Float64,
  models Array(String), tools Array(String), agents Array(String), mcp_servers Array(String),
  tasks Array(String), service_name Nullable(String), environment Nullable(String),
  session_id Nullable(String), user_id Nullable(String), properties Map(String, String),
  run_failed Bool`;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  database = `rql_test_${randomBytes(6).toString("hex")}`;
  const admin = await openClickHouse(testClickHouseSettings(database), { database: null });
  await admin.command({ query: `CREATE DATABASE ${database}` });
  await admin.close();
  client = await openClickHouse(testClickHouseSettings(database));
  for (const query of [
    `CREATE TABLE traces (${TRACE_COLUMNS}) ENGINE = MergeTree ORDER BY trace_id`,
    `CREATE VIEW sessions AS SELECT * FROM traces WHERE session_id IS NOT NULL`,
    `CREATE VIEW users AS SELECT * FROM traces WHERE user_id IS NOT NULL`,
    `CREATE TABLE events (trace_id String, span_id String, name String,
       started_at DateTime64(3, 'UTC'), duration_ms Float64, model Nullable(String),
       attributes Map(String, String)) ENGINE = MergeTree ORDER BY span_id`,
  ])
    await client.command({ query });
  const trace = (
    id: string,
    started: string,
    rest: Partial<Record<string, unknown>>,
  ): Record<string, unknown> => ({
    trace_id: id,
    started_at: started,
    known_at: started,
    duration_ms: 1000,
    has_error: false,
    input_tokens: 0,
    output_tokens: 0,
    cost_usd: 0,
    models: [],
    tools: [],
    agents: [],
    mcp_servers: [],
    tasks: [],
    service_name: null,
    environment: null,
    session_id: null,
    user_id: null,
    properties: {},
    run_failed: false,
    ...rest,
  });
  await client.insert({
    table: "traces",
    format: "JSONEachRow",
    values: [
      trace("t1", "2026-11-25 01:10:00.000", {
        input_tokens: 100,
        output_tokens: 10,
        cost_usd: 0.5,
        models: ["gpt-4o", "claude"],
        tools: ["search"],
        service_name: "api",
        environment: "prod",
        session_id: "s1",
        user_id: "u1",
        properties: { plan: "pro" },
      }),
      trace("t2", "2026-11-25 01:50:00.000", {
        has_error: true,
        run_failed: true,
        input_tokens: 200,
        output_tokens: 20,
        cost_usd: 1.5,
        duration_ms: 3000,
        models: ["gpt-4o"],
        service_name: "worker",
        environment: "prod",
        session_id: "s1",
        user_id: "u1",
      }),
      trace("t3", "2026-11-25 05:00:00.000", {
        input_tokens: 300,
        output_tokens: 30,
        duration_ms: 2000,
        tools: ["search", "fetch"],
        service_name: "api",
        environment: "dev",
        session_id: "s2",
        properties: { plan: "free" },
      }),
      // Before the window: no query reads it.
      trace("t4", "2026-11-24 23:00:00.000", {
        has_error: true,
        run_failed: true,
        cost_usd: 9,
        models: ["gpt-4o"],
        session_id: "s1",
        user_id: "u1",
      }),
    ],
  });
  await client.insert({
    table: "events",
    format: "JSONEachRow",
    values: [
      ["t1", "e1", "2026-11-25 01:10:00.000", { k: "a" }],
      ["t1", "e2", "2026-11-25 01:10:01.000", {}],
      ["t2", "e3", "2026-11-25 01:50:00.000", { k: "b" }],
      ["t3", "e4", "2026-11-25 05:00:00.000", { k: "c" }],
    ].map(([trace_id, span_id, started_at, attributes]) => ({
      trace_id,
      span_id,
      name: "span",
      started_at,
      duration_ms: 1,
      model: null,
      attributes,
    })),
  });
});

after(async () => {
  if (CLICKHOUSE_SKIP) return;
  await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  await client.close();
});

/** The rows of one RQL query on ClickHouse, as the runner gives them. */
async function rows(text: string, filter: RqlPageFilter = {}): Promise<unknown[][]> {
  const compiled = await compileRql(text, { now: NOW, window: WINDOW, filter, properties: "any" });
  assert.ok(compiled.ok, JSON.stringify(compiled));
  assert.ok(compiled.query);
  const printed = printClickHouse(compiled.query, compiled.limit + 1, { database });
  const result = await client.query({
    query: cutCellsClickHouseSql(printed.sql, compiled.columns),
    query_params: clickHouseParams(printed.params),
    clickhouse_settings: CLICKHOUSE_RQL_SETTINGS,
    format: "JSONCompactEachRow",
  });
  const raw = ((await result.json()) as unknown[][]).map((row) =>
    decodeClickHouseRow(row, compiled.columns),
  );
  return shapeRows(
    raw,
    compiled.columns.map(({ type }) => type),
    { limit: compiled.limit, capped: !compiled.ownLimit },
  ).rows;
}

const CASES: [string, string, unknown[][], RqlPageFilter?][] = [
  [
    "count, sum, avg, min and max",
    "select count(*), sum(cost_usd), avg(input_tokens), min(started_at), max(service_name), count(distinct service_name), count(user_id) from traces",
    [[3, 2, 200, "2026-11-25T01:10:00.000Z", "worker", 2, 2]],
  ],
  [
    "aggregates over no row are null, counts are 0",
    "select count(*), sum(cost_usd), avg(cost_usd), min(started_at), p95(cost_usd), count_if(has_error), rate(has_error) from traces where service_name = 'none'",
    [[0, null, null, null, null, 0, null]],
  ],
  [
    "coalesce of a number and an integer literal, as a metric's sum with nothing as 0",
    "select coalesce(sum(cost_usd), 0), coalesce(sum(cost_usd), 0) + 1 from traces",
    [[2, 3]],
  ],
  [
    "coalesce of a number over no row gives the integer literal",
    "select coalesce(sum(cost_usd), 0), coalesce(avg(input_tokens), 7) from traces where service_name = 'none'",
    [[0, 7]],
  ],
  [
    "time_bucket by the hour",
    "select time_bucket('1 hour', started_at) as hour, count(*) from traces group by hour order by hour",
    [
      ["2026-11-25T01:00:00.000Z", 2],
      ["2026-11-25T05:00:00.000Z", 1],
    ],
  ],
  [
    "time_bucket by the week starts on a Monday",
    "select time_bucket('1 week', started_at) as week, count(*) from traces group by week",
    [["2026-11-23T00:00:00.000Z", 3]],
  ],
  [
    "time_bucket of 5 hours counts from the Monday origin",
    "select time_bucket('5 hours', started_at) as b, count(*) from traces group by b order by b",
    [
      ["2026-11-24T22:00:00.000Z", 2],
      ["2026-11-25T03:00:00.000Z", 1],
    ],
  ],
  [
    "percentile and p90 interpolate as percentile_cont",
    "select percentile(cost_usd, 0.5), p90(input_tokens) from traces",
    [[0.5, 280]],
  ],
  [
    "contains, count_if and rate",
    "select count_if(contains(models, 'gpt-4o')), rate(has_error), count_if(has_error) from traces",
    [[2, 1 / 3, 1]],
  ],
  [
    "each reads a row once per distinct value; an empty list gives no row",
    "select each(models) as model, count(*) from traces group by model order by model",
    [
      ["claude", 1],
      ["gpt-4o", 2],
    ],
  ],
  [
    "two lists of each give each pair",
    "select count(*) from traces where contains(models, 'gpt-4o') and each(models) = each(models) and each(tools) is not null",
    [[2]],
  ],
  [
    "first, last, arg_max and arg_min",
    "select first(service_name), last(service_name), arg_max(trace_id, cost_usd), arg_min(trace_id, cost_usd) from traces",
    [["api", "api", "t2", "t3"]],
  ],
  [
    "cardinality, properties, coalesce",
    "select trace_id, cardinality(tools), properties['plan'], coalesce(user_id, 'none') from traces order by trace_id",
    [
      ["t1", 1, "pro", "u1"],
      ["t2", 0, null, "u1"],
      ["t3", 2, "free", "none"],
    ],
  ],
  [
    "lag and lead",
    "select trace_id, lag(cost_usd) over (order by started_at), lead(trace_id, 2) over (order by started_at) from traces order by started_at",
    [
      ["t1", null, "t3"],
      ["t2", 0.5, null],
      ["t3", 1.5, null],
    ],
  ],
  [
    "a null sorts first going down, as in Postgres",
    "select user_id from traces order by user_id desc",
    [[null], ["u1"], ["u1"]],
  ],
  [
    "a null sorts last going up",
    "select user_id from traces order by user_id",
    [["u1"], ["u1"], [null]],
  ],
  [
    "division is a real division",
    "select sum(input_tokens) / count(*), 1 / 4 from traces",
    [[200, 0.25]],
  ],
  [
    "in, between, like and is not true",
    "select count(*) from traces where service_name in ('api', 'x') and input_tokens between 100 and 250 and environment like 'pr%' and has_error is not true",
    [[1]],
  ],
  [
    "not in skips a null, as in Postgres",
    "select count(*) from traces where user_id not in ('u2')",
    [[2]],
  ],
  [
    "sessions: the totals of their traces in the window",
    "select session_id, trace_count, error_count, cost_usd, input_tokens, total_duration_ms, first_trace_at from sessions order by session_id",
    [
      ["s1", 2, 1, 2, 300, 4000, "2026-11-25T01:10:00.000Z"],
      ["s2", 1, 0, 0, 300, 2000, "2026-11-25T05:00:00.000Z"],
    ],
  ],
  [
    "users: their sessions and traces",
    "select user_id, session_count, trace_count from users order by user_id",
    [["u1", 1, 2]],
  ],
  [
    "a subquery's output named as a column does not hide the column",
    "select service_name, input_tokens from (select service_name, sum(input_tokens) as input_tokens from traces where input_tokens > 150 group by service_name order by input_tokens desc) as s",
    [
      ["api", 300],
      ["worker", 200],
    ],
  ],
  [
    "a missing attribute is null",
    "select span_id, attributes['k'] from events order by span_id",
    [
      ["e1", "a"],
      ["e2", null],
      ["e3", "b"],
      ["e4", "c"],
    ],
  ],
  [
    "a list cell is the list",
    "select trace_id, models from traces order by trace_id limit 2",
    [
      ["t1", ["gpt-4o", "claude"]],
      ["t2", ["gpt-4o"]],
    ],
  ],
  [
    "the page filter on traces",
    "select count(*) from traces",
    [[1]],
    { models: ["gpt-4o"], properties: { plan: ["pro"] } },
  ],
  [
    "the page filter on events keeps the rows of matching traces",
    "select count(*) from events",
    [[3]],
    { services: ["api"] },
  ],
  [
    "the page filter keeps the filtered values of each",
    "select each(models) as model, count(*) from traces group by model",
    [["claude", 1]],
    { models: ["claude"] },
  ],
  [
    "the page filter on sessions narrows the traces before their totals",
    "select session_id, trace_count from sessions order by session_id",
    [["s1", 1]],
    { status: "failed" },
  ],
  [
    "the page filter without a property",
    "select trace_id from traces order by trace_id",
    [["t2"]],
    { withoutProperties: ["plan"] },
  ],
];

for (const [name, text, expected, filter] of CASES)
  test(`ClickHouse: ${name}`, { skip: CLICKHOUSE_SKIP }, async () => {
    const got = await rows(text, filter);
    assert.equal(got.length, expected.length, JSON.stringify(got));
    for (const [i, row] of got.entries())
      for (const [j, cell] of row.entries()) {
        const want = expected[i][j];
        if (typeof want === "number" && typeof cell === "number")
          assert.ok(Math.abs(cell - want) < 1e-9, `${JSON.stringify(got)}`);
        else assert.deepEqual(cell, want, JSON.stringify(got));
      }
  });

test("ClickHouse: a division by zero is an error", { skip: CLICKHOUSE_SKIP }, async () => {
  await assert.rejects(
    rows("select sum(cost_usd) / count_if(service_name = 'none') from traces"),
    (error: unknown) => {
      assert.match(String(error), /division by zero/);
      assert.equal(clickHouseErrorKind(error), "failed");
      return true;
    },
  );
});

test("ClickHouse: a long text and a long list are cut", { skip: CLICKHOUSE_SKIP }, async () => {
  const long = "x".repeat(20_000);
  await client.insert({
    table: "events",
    format: "JSONEachRow",
    values: [
      {
        trace_id: "t1",
        span_id: "long",
        name: long,
        started_at: "2026-11-25 01:20:00.000",
        duration_ms: 1,
        model: null,
        attributes: { big: long },
      },
    ],
  });
  try {
    const [[name, attributes]] = await rows(
      "select name, attributes from events where span_id = 'long'",
    );
    assert.equal(typeof name, "string");
    assert.equal(typeof attributes, "string", "an object over the cap is the text of its JSON");
    assert.ok((attributes as string).startsWith('{"big":"xxx'));
  } finally {
    await client.command({
      query: "ALTER TABLE events DELETE WHERE span_id = 'long'",
      clickhouse_settings: { mutations_sync: "2" },
    });
  }
});
