import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql, describeRqlSchema } from "../compile";
import { printed } from "./test-support";

/**
 * first, last, arg_max, arg_min and cardinality: the per-run values that investigations took from
 * the database ("the first model of each run", "the tool of the slowest call").
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");

async function sqlOf(text: string): Promise<{ sql: string; columns: unknown[] }> {
  const result = await compileRql(text, { now: NOW, content: "allowed" });
  if (!result.ok) assert.fail(`${text}: ${result.error.code}: ${result.error.message}`);
  return { sql: printed(result).sql, columns: result.columns };
}

async function refusal(text: string): Promise<{ code: string; fix?: string }> {
  const result = await compileRql(text, { now: NOW, content: "allowed" });
  assert.ok(!result.ok, `${text} compiled: ${JSON.stringify(result)}`);
  return result.error;
}

test("first(x) is the earliest value of x that is not null, by the table's time", async () => {
  const { columns } = await sqlOf(
    "select trace_id, first(model) as first_model from events group by trace_id",
  );
  assert.deepEqual(columns.at(1), { name: "first_model", type: "text" });
});

test("last(x) is the latest value of x that is not null, by the table's time", async () => {
  const { columns } = await sqlOf("select last(cost_usd) from traces");
  assert.deepEqual(columns, [{ name: "last", type: "number" }]);
});

test("first and last order by the time column of their table", async () => {
  assert.match(
    (await sqlOf("select first(model) from prompts")).sql,
    /argMinIfOrNull\(assumeNotNull\("model"\), \(assumeNotNull\("occurred_at"\)/,
  );
  assert.match(
    (await sqlOf("select last(value) from scores")).sql,
    /argMaxIfOrNull\(assumeNotNull\("value"\), \(assumeNotNull\("trace_started_at"\)/,
  );
});

test("arg_max(x, y) and arg_min(x, y) are the x of the row with the largest or smallest y", async () => {
  const { columns } = await sqlOf(
    "select trace_id, arg_max(name, duration_ms) as slowest, arg_min(name, duration_ms) as fastest from events group by trace_id",
  );
  assert.deepEqual(columns.slice(1), [
    { name: "slowest", type: "text" },
    { name: "fastest", type: "text" },
  ]);
});

test("cardinality(list) is the number of values of a list column", async () => {
  const { columns } = await sqlOf(
    "select trace_id, cardinality(tools) as tools from traces where cardinality(models) > 1",
  );
  assert.deepEqual(columns.at(1), { name: "tools", type: "integer" });
});

test("cardinality groups like a column: a key of GROUP BY, never an aggregate", async () => {
  await sqlOf("select cardinality(models) as n, count(*) from traces group by n order by n");
  assert.equal(
    (await refusal("select cardinality(models), count(*) from traces")).code,
    "ungrouped_column",
  );
});

test("the pick functions refuse wrong types, arguments and nesting", async () => {
  for (const [text, code] of [
    ["select first(models) from traces", "type_mismatch"],
    ["select first(attributes) from events", "type_mismatch"],
    ["select first(model, started_at) from events", "wrong_arguments"],
    ["select arg_max(model) from events", "wrong_arguments"],
    ["select arg_max(trace_id, models) from traces", "type_mismatch"],
    ["select arg_max(models, cost_usd) from traces", "type_mismatch"],
    ["select first(count(*)) from events", "aggregate_misuse"],
    ["select arg_max(model, max(duration_ms)) from events", "aggregate_misuse"],
    ["select trace_id from events where first(model) = 'a'", "aggregate_misuse"],
    ["select cardinality(model) from events", "type_mismatch"],
    ["select cardinality(models, tools) from traces", "wrong_arguments"],
  ] as const) {
    const error = await refusal(text);
    assert.equal(error.code, code, `${text}: ${JSON.stringify(error)}`);
  }
});

test("first and last refuse a totals table, with arg_max as the fix", async () => {
  for (const text of [
    "select first(user_id) from sessions",
    "select last(trace_count) from users",
  ]) {
    const error = await refusal(text);
    assert.equal(error.code, "wrong_arguments", text);
    assert.match(error.fix ?? "", /arg_max|arg_min/);
  }
});

test("describe_rql_schema lists first, last, arg_max, arg_min and cardinality", () => {
  const names = describeRqlSchema().functions.map((fn) => fn.name);
  for (const name of ["first", "last", "arg_max", "arg_min", "cardinality"]) {
    assert.ok(names.includes(name), name);
  }
});
