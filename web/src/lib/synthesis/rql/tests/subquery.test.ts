import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql, describeRqlSchema, RQL_LIMITS } from "../compile";

/**
 * One level of subquery in FROM, and lead/lag: "per run, then across runs" in one query. The
 * inner query reads its table in the window, under the page filter; only the outer result has
 * the row cap.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");
const FROM = "2026-11-24T12:00:00.000Z";
const TO = "2026-11-25T12:00:00.000Z";

const PER_RUN =
  "select avg(errors) as avg_errors, count(*) as runs from (select trace_id, count_if(status = 'error') as errors from events group by trace_id) as per_run";

async function compiled(text: string) {
  const result = await compileRql(text, { now: NOW });
  if (!result.ok)
    assert.fail(`${text}: ${result.error.code}: ${result.error.message} ${result.error.fix}`);
  return result;
}

async function refusal(text: string): Promise<{ code: string; message: string; fix?: string }> {
  const result = await compileRql(text, { now: NOW });
  assert.ok(!result.ok, `${text} compiled: ${JSON.stringify(result)}`);
  return result.error;
}

test("a FROM subquery groups per run inside, aggregates outside, and caps only the outer rows", async () => {
  const result = await compiled(PER_RUN);
  assert.equal(
    result.sql,
    'select avg("errors") as "c1", count(*) as "c2" from (select "trace_id" as "trace_id", count(*) filter (where ("status" = $3::text)) as "errors" from "rql"."events" where "started_at" >= $1::timestamptz and "started_at" < $2::timestamptz group by "trace_id") as "sub" limit $4::bigint',
  );
  assert.deepEqual(result.params, [FROM, TO, "error", RQL_LIMITS.defaultLimit]);
  assert.equal(result.limitParam, 3);
  assert.equal(result.table, "events");
  assert.deepEqual(result.columns, [
    { name: "avg_errors", type: "number" },
    { name: "runs", type: "integer" },
  ]);
  assert.equal(result.oneRow, true);
});

test("the inner LIMIT is its own: never lowered to maxLimit", async () => {
  const result = await compiled(
    "select count(*) from (select trace_id from traces order by duration_ms desc limit 5000) as t",
  );
  assert.match(
    result.sql,
    /order by "duration_ms" desc limit \$3::bigint\) as "sub" limit \$4::bigint$/,
  );
  assert.deepEqual(result.params.slice(2), [5000, RQL_LIMITS.defaultLimit]);
});

test("the outer query reads the inner columns by name, with WHERE, GROUP BY, HAVING and ORDER BY", async () => {
  const result = await compiled(
    "select first_model, count(*) as runs from (select trace_id, first(model) as first_model, count(*) as spans from events group by trace_id) as r where spans > 2 group by first_model having count(*) > 1 order by runs desc",
  );
  assert.match(
    result.sql,
    /^select "first_model" as "c1", count\(\*\) as "c2" from \(select .* group by "trace_id"\) as "sub" where \("spans" > \$\d+::bigint\) group by "first_model" having \(count\(\*\) > \$\d+::bigint\) order by "c2" desc limit \$\d+::bigint$/,
  );
});

test("an alias in the subquery's ORDER BY and GROUP BY prints its name, not cN", async () => {
  const result = await compiled(
    "select avg(n) from (select time_bucket('1 hour', started_at) as hour, count(*) as n from traces group by 1 order by n desc limit 3) as top",
  );
  assert.match(
    result.sql,
    /group by date_bin\(.*\) order by "n" desc limit \$\d+::bigint\) as "sub"/,
  );
});

test("a subquery groups by the expression of a position, never by a name an input column has", async () => {
  const result = await compiled(
    "select count(*) from (select service_name as model, count(*) as n from events group by 1) as s",
  );
  assert.match(result.sql, /group by "service_name"\) as "sub"/);
});

test("a subquery of a totals table and a select * subquery both read", async () => {
  await compiled("select avg(trace_count) from (select * from sessions) as s");
  await compiled(
    "select max(n) from (select session_id, count(*) as n from traces group by session_id) s",
  );
});

test("a column the subquery does not give is refused with the subquery's columns", async () => {
  const error = await refusal(
    "select model from (select trace_id, count(*) as n from events group by trace_id) as r",
  );
  assert.equal(error.code, "unknown_column");
  assert.match(error.message, /The subquery has no column model/);
  assert.match(error.fix ?? "", /trace_id, n/);
});

test("a subquery inside a subquery is refused with a clear error", async () => {
  const error = await refusal(
    "select count(*) from (select n from (select trace_id, count(*) as n from events group by trace_id) as a) as b",
  );
  assert.equal(error.code, "subquery");
  assert.match(error.message, /one level/);
  assert.match(error.fix ?? "", /FROM/);
});

test("subqueries outside FROM, joins and set operations inside stay refused", async () => {
  for (const [text, code] of [
    ["select count(*) from traces where trace_id in (select trace_id from events)", "subquery"],
    ["select count(*) from (select trace_id from traces) a join events e on true", "join"],
    ["select count(*) from (select 1 union select 2) as u", "set_operation"],
    ["select count(*) from (select trace_id from traces join events on true) as u", "join"],
  ] as const) {
    const error = await refusal(text);
    assert.equal(error.code, code, `${text}: ${JSON.stringify(error)}`);
  }
});

test("each output of a subquery needs a plain name", async () => {
  const error = await refusal(
    'select count(*) from (select count(*) as "Run Count" from traces) as r',
  );
  assert.equal(error.code, "subquery");
  assert.match(error.fix ?? "", /lowercase/);
});

test("first and last are refused on a subquery: its rows have no time of their own", async () => {
  const error = await refusal(
    "select first(n) from (select trace_id, count(*) as n from events group by trace_id) as r",
  );
  assert.equal(error.code, "wrong_arguments");
  assert.match(error.fix ?? "", /arg_min/);
});

test("lag(x) and lead(x, n) over a partition, ordered by time", async () => {
  const result = await compiled(
    "select trace_id, model, lag(model) over (partition by trace_id order by started_at) as previous, lead(duration_ms, 2) over (partition by trace_id order by started_at desc, span_id) as later from events",
  );
  assert.match(
    result.sql,
    /lag\("model", 1\) over \(partition by "trace_id" order by "started_at"\) as "c3", lead\("duration_ms", 2\) over \(partition by "trace_id" order by "started_at" desc, "span_id"\) as "c4"/,
  );
  assert.deepEqual(result.columns.slice(2), [
    { name: "previous", type: "text" },
    { name: "later", type: "number" },
  ]);
});

test("lead and lag inside a subquery, then counted outside: model switches per run", async () => {
  const result = await compiled(
    "select count_if(model <> previous) as switches from (select model, lag(model) over (partition by trace_id order by started_at) as previous from events where type = 'llm_call') as s",
  );
  assert.match(result.sql, /from \(select "model" as "model", lag\("model", 1\) over/);
});

test("lead and lag refuse a missing OVER, a missing ORDER BY, groups and other clauses", async () => {
  for (const [text, code] of [
    ["select lag(model) from events", "wrong_arguments"],
    ["select lag(model) over (partition by trace_id) from events", "wrong_arguments"],
    ["select lag(model, 0) over (order by started_at) from events", "wrong_arguments"],
    ["select lag(model, 'a') over (order by started_at) from events", "wrong_arguments"],
    ["select lag(model, 1, 'x') over (order by started_at) from events", "wrong_arguments"],
    [
      "select trace_id, lag(trace_id) over (order by trace_id) from events group by trace_id",
      "aggregate_misuse",
    ],
    [
      "select count(*) from events where lag(model) over (order by started_at) = 'a'",
      "aggregate_misuse",
    ],
    ["select lag(count(*)) over (order by started_at) from events", "aggregate_misuse"],
    ["select row_number() over (order by started_at) from events", "unsupported_clause"],
    ["select lag(models) over (order by started_at) from traces", "type_mismatch"],
  ] as const) {
    const error = await refusal(text);
    assert.equal(error.code, code, `${text}: ${JSON.stringify(error)}`);
  }
});

test("describe_rql_schema gives lead, lag and the subquery rule", () => {
  const schema = describeRqlSchema();
  const names = schema.functions.map((fn) => fn.name);
  assert.ok(names.includes("lead") && names.includes("lag"));
  assert.ok(
    schema.rules.some((rule: string) => /subquery/i.test(rule) && /one level/i.test(rule)),
    JSON.stringify(schema.rules),
  );
  assert.ok(schema.examples.some((example) => example.rql.includes(") as per_run")));
});
