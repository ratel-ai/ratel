import assert from "node:assert/strict";
import { test } from "node:test";
import { inProcessAstParser } from "../adapters/pgsql-ast-parser";
import { compileRql } from "../compile";
import { shapeRows } from "../domain/result";
import { type RqlResultShape, resultShape } from "../domain/result-shape";

/**
 * What the rows of a checked query are: one trace, session or span each, or neither, and which
 * output column holds a real id, a duration or a cost. The console draws its tables from this.
 * And the value of a cell by the type of its column.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");

async function shapeOf(text: string): Promise<RqlResultShape> {
  const result = await compileRql(text, { now: NOW, content: "allowed" }, inProcessAstParser);
  if (!result.ok) assert.fail(`${text}: ${result.error.message}`);
  return resultShape(result.query.select);
}

const entityOf = async (text: string) => (await shapeOf(text)).entity;
const linksOf = async (text: string) => (await shapeOf(text)).columns.map(({ link }) => link);

test("a row of traces, sessions, events or tool_calls with its id selected is one record", async () => {
  assert.deepEqual(
    await entityOf(
      "select started_at, trace_id, cost_usd from traces where contains(tools, 'a') and not contains(tools, 'b') order by started_at desc limit 100",
    ),
    { kind: "trace", id: 1 },
  );
  assert.deepEqual(await entityOf("select session_id, trace_count from sessions"), {
    kind: "session",
    id: 0,
  });
  assert.deepEqual(await entityOf("select name, span_id, trace_id from events"), {
    kind: "span",
    traceId: 2,
    spanId: 1,
  });
  assert.deepEqual(await entityOf("select tool, trace_id as t, span_id as s from tool_calls"), {
    kind: "span",
    traceId: 1,
    spanId: 2,
  });
  // The first of two columns of the same id names the record.
  assert.deepEqual(await entityOf("select trace_id as a, trace_id as b from traces"), {
    kind: "trace",
    id: 0,
  });
  assert.deepEqual(await entityOf("select * from sessions"), { kind: "session", id: 0 });
});

test("a subquery in FROM keeps the records of its table while neither select groups", async () => {
  assert.deepEqual(
    await entityOf(
      "select run from (select trace_id as run, started_at as at from traces) as t order by at",
    ),
    { kind: "trace", id: 0 },
  );
  assert.equal(
    await entityOf(
      "select trace_id from (select trace_id, count(*) as n from traces group by trace_id) as t",
    ),
    null,
  );
});

test("rows that are not one record each have no entity", async () => {
  for (const text of [
    // Grouped, also with no GROUP BY.
    "select trace_id, count(*) as spans from events group by trace_id",
    "select trace_id from traces group by trace_id",
    "select max(trace_id) as trace_id from traces",
    // One row per value of a list.
    "select trace_id, each(tools) as tool from traces",
    // No id, or the id of something else than the row.
    "select started_at, cost_usd from traces",
    "select session_id from traces",
    "select trace_id from events",
    "select span_id from events",
    "select trace_id, value from scores",
    "select user_id from users",
    "select model from prompts",
    // A name is not the id.
    "select service_name as trace_id from traces",
    "select coalesce(trace_id, 'x') as trace_id from traces",
  ]) {
    assert.equal(await entityOf(text), null, text);
  }
});

test("only a column that reads the real id column is a link", async () => {
  assert.deepEqual(
    await linksOf(
      "select trace_id as t, session_id, service_name as trace_id, max(session_id) as s from traces group by trace_id, session_id, service_name",
    ),
    [{ to: "trace" }, { to: "session" }, undefined, undefined],
  );
  assert.deepEqual(await linksOf("select trace_id, value from scores"), [
    { to: "trace" },
    undefined,
  ]);
  // A span opens inside its trace: without the trace there is nothing to open.
  assert.deepEqual(await linksOf("select span_id, trace_id, parent_span_id from events"), [
    { to: "span", trace: 1 },
    { to: "trace" },
    undefined,
  ]);
  assert.deepEqual(await linksOf("select span_id, name from events"), [undefined, undefined]);
  // The id goes through a subquery under its new name, and not through an aggregate of one.
  assert.deepEqual(
    await linksOf(
      "select run, newest from (select trace_id as run, max(span_id) as newest from events group by trace_id) as r",
    ),
    [{ to: "trace" }, undefined],
  );
});

test("a duration and a cost keep their unit through aggregates, sums and subqueries", async () => {
  const { columns } = await shapeOf(
    "select avg(duration_ms) as a, p95(duration_ms) as b, sum(cost_usd) as c, count(*) as d, sum(cost_usd) / count(*) as e, sum(duration_ms) - min(duration_ms) as f, arg_max(cost_usd, duration_ms) as g, sum(input_tokens) as cost_usd from traces",
  );
  assert.deepEqual(
    columns.map(({ unit }) => unit),
    ["duration", "duration", "cost", undefined, undefined, "duration", "cost", undefined],
  );
  const nested = await shapeOf(
    "select avg(spent) as mean from (select session_id, sum(cost_usd) as spent from traces group by session_id) as s",
  );
  assert.equal(nested.columns[0].unit, "cost");
});

test("a column under its own name says which column of the table it is", async () => {
  const { table, columns } = await shapeOf(
    "select trace_id, cost_usd, cost_usd as spend, duration_ms + 1 as duration_ms from traces",
  );
  assert.equal(table, "traces");
  assert.deepEqual(
    columns.map(({ source }) => source),
    ["trace_id", "cost_usd", undefined, undefined],
  );
});

test("a boolean cell is true, false or null, and a number cell keeps its 0 and 1", () => {
  const { rows } = shapeRows(
    [
      [0, 0, 0, "0"],
      [1, 1, 1, "1"],
      [false, null, null, null],
      [true, undefined, 0.5, "2"],
    ],
    ["boolean", "boolean", "number", "integer"],
    { limit: 10, capped: true },
  );
  assert.deepEqual(rows, [
    [false, false, 0, 0],
    [true, true, 1, 1],
    [false, null, null, null],
    [true, null, 0.5, 2],
  ]);
});
