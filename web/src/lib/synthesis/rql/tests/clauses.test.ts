import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql } from "../compile";
import { chTime, printed } from "./test-support";

const NOW = new Date("2026-11-25T12:00:00.000Z");
const FROM = "2026-11-24T12:00:00.000Z";
const TO = "2026-11-25T12:00:00.000Z";
/** The window bounds as the print binds them. */
const BOUNDS = [chTime(FROM), chTime(TO)];

async function compiled(text: string) {
  const result = await compileRql(text, { now: NOW, content: "allowed" });
  if (!result.ok) assert.fail(`${result.error.code}: ${result.error.message}`);
  return result;
}

test("a select of columns reads the view in the default window, with the default limit", async () => {
  const result = await compiled("select name, model from events");
  assert.deepEqual(printed(result).params, [...BOUNDS, 100]);
  assert.deepEqual(result.columns, [
    { name: "name", type: "text" },
    { name: "model", type: "text" },
  ]);
  assert.equal(result.table, "events");
  assert.deepEqual(result.window, { from: FROM, to: TO });
  assert.equal(result.limit, 100);
});

test("WHERE joins the window with AND, and each literal is a parameter", async () => {
  const result = await compiled(
    "select trace_id from events where type = 'tool_call' and duration_ms > 1000 and cost_usd <= 0.5",
  );
  assert.deepEqual(printed(result).params, [...BOUNDS, "tool_call", 1000, 0.5, 100]);
});

test("WHERE reads the RQL operators", async () => {
  const result = await compiled(
    "select name from events where status != 'ok' or name like 'chat%' or name not ilike '%x' or model in ('a', 'b') or model not in ('c') or input_tokens between 1 and 9 or input_tokens not between 2 and 3 or model is null or model is not null or not (output_tokens < 1) or -input_tokens >= 2",
  );
  assert.deepEqual(printed(result).params, [
    ...BOUNDS,
    "ok",
    "chat%",
    "%x",
    "a",
    "b",
    "c",
    1,
    9,
    2,
    3,
    100,
  ]);
});

test("a text literal compared with a timestamp is a timestamp parameter", async () => {
  const result = await compiled(
    "select trace_id from traces where started_at >= '2026-11-25' and '2026-11-25 06:30:00' > started_at and started_at < '2026-11-25T08:00:00+02:00'",
  );
  assert.deepEqual(printed(result).params, [
    ...BOUNDS,
    "2026-11-25 00:00:00.000",
    "2026-11-25 06:30:00.000",
    "2026-11-25 06:00:00.000",
    100,
  ]);
});

test("arithmetic reads numbers, and / divides as a number", async () => {
  const result = await compiled(
    "select cost_usd / output_tokens as per_token, input_tokens + output_tokens * 2 from traces",
  );
  assert.deepEqual(result.columns, [
    { name: "per_token", type: "number" },
    { name: "column_2", type: "integer" },
  ]);
});

test("select * lists the catalog columns of the table", async () => {
  const result = await compiled("select * from users");
  assert.deepEqual(
    result.columns.map((column) => column.name),
    [
      "user_id",
      "session_count",
      "trace_count",
      "error_count",
      "first_trace_at",
      "last_trace_at",
      "total_duration_ms",
      "input_tokens",
      "output_tokens",
      "cost_usd",
    ],
  );
});

test("GROUP BY groups by a column, an alias or a position", async () => {
  const byColumn = await compiled("select model, count(*) as calls from events group by model");
  assert.deepEqual(byColumn.columns, [
    { name: "model", type: "text" },
    { name: "calls", type: "integer" },
  ]);
  await compiled(
    "select attributes['gen_ai.tool.name'] as tool, count(*) from events group by tool",
  );
  await compiled("select service_name, environment, count(*) from traces group by 1, 2");
});

test("an expression of the select matches the same expression in GROUP BY", async () => {
  const result = await compiled(
    "select attributes['gen_ai.tool.name'], count(*) from events group by attributes['gen_ai.tool.name']",
  );
  assert.deepEqual(printed(result).params, [...BOUNDS, "gen_ai.tool.name", 100]);
});

test("LIMIT under the cap is kept as a parameter", async () => {
  const result = await compiled("select trace_id from traces limit 5");
  assert.equal(result.limit, 5);
  assert.deepEqual(printed(result).params, [...BOUNDS, 5]);
});

test("names in any case read as the catalog names, and an output name is unique", async () => {
  const result = await compiled("SELECT Model, MODEL, Count(*) FROM Events GROUP BY model");
  assert.deepEqual(result.columns, [
    { name: "model", type: "text" },
    { name: "model_2", type: "text" },
    { name: "count", type: "integer" },
  ]);
});

test("each clause of RQL compiles: a boolean condition, a table alias, HAVING, ORDER BY, DISTINCT, <>", async () => {
  for (const text of [
    "select trace_id from traces where has_error and root_error is not true",
    "select t.trace_id, traces.cost_usd from traces as t where t.has_error",
    "select model, count(*) as calls from events group by model having calls > 10 and sum(cost_usd) > 1.5",
    "select model, count(*) as calls from events group by model order by calls desc, 1 asc nulls last, max(duration_ms) desc nulls first",
    "select trace_id from traces order by cost_usd desc",
    "select distinct model from events",
    "select scorer, avg(value) from scores group by scorer",
    "select name from events where model <> 'x'",
  ])
    await compiled(text);
});

test("oneRow: no GROUP BY and only aggregates give one row at most", async () => {
  for (const [text, oneRow] of [
    ["select count(*) from traces", true],
    ["select avg(duration_ms) / 1000 as seconds, max(cost_usd) from traces where has_error", true],
    ["select count(*) from traces group by service_name", false],
    ["select service_name, count(*) from traces group by service_name", false],
    ["select duration_ms from traces", false],
    ["select distinct count(*) from traces", false],
  ] as const)
    assert.equal((await compiled(text)).oneRow, oneRow, text);
});
