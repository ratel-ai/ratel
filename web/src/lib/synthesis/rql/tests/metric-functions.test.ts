import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql, RQL_LIMITS } from "../compile";
import { chTime, printed } from "./test-support";

/**
 * What RQL needs to express each metric of the form: `rate`, `coalesce`, `each`, the `prompts`
 * table, a window by known time, and the long window of a console run.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");
const FROM = "2026-11-24T12:00:00.000Z";
const TO = "2026-11-25T12:00:00.000Z";
const BOUNDS = [chTime(FROM), chTime(TO)];
const DAY_MS = 86_400_000;

async function compiled(text: string, options: Partial<Parameters<typeof compileRql>[1]> = {}) {
  const result = await compileRql(text, { now: NOW, content: "allowed", ...options });
  if (!result.ok) assert.fail(`${result.error.code}: ${result.error.message}`);
  return result;
}

test("rate(condition) is the share of rows where it is true, a null counting as not true", async () => {
  const result = await compiled(
    "select rate(coalesce(root_error, has_error)) as failed from traces",
  );
  assert.deepEqual(printed(result).params, [...BOUNDS, 100]);
  assert.deepEqual(result.columns, [{ name: "failed", type: "number" }]);
  assert.equal(result.oneRow, true);
});

test("rate takes one condition, never a number or an aggregate", async () => {
  for (const [text, code] of [
    ["select rate(duration_ms) from traces", "type_mismatch"],
    ["select rate(has_error, root_error) from traces", "wrong_arguments"],
    ["select rate(count(*) > 1) from traces", "aggregate_misuse"],
    ["select trace_id from traces where rate(has_error) > 0", "aggregate_misuse"],
  ] as const) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    assert.ok(!result.ok && result.error.code === code, `${text}: ${JSON.stringify(result)}`);
  }
});

test("coalesce gives the first value that is not null, with the type of its values", async () => {
  const result = await compiled(
    "select coalesce(sum(cost_usd), 0) as cost, coalesce(sum(input_tokens), 0) as tokens, coalesce(service_name, 'none') as service from traces group by service",
  );
  assert.deepEqual(printed(result).params, [...BOUNDS, 0, "none", 100]);
  assert.deepEqual(
    result.columns.map(({ type }) => type),
    ["number", "integer", "text"],
  );
});

test("coalesce reads a text literal as a timestamp next to a timestamp", async () => {
  const result = await compiled("select coalesce(scored_at, '2026-11-01') from scores");
  assert.deepEqual(printed(result).params.slice(2, 3), ["2026-11-01 00:00:00.000"]);
  assert.equal(result.columns[0].type, "timestamp");
});

test("coalesce refuses one argument, and values of two types", async () => {
  for (const [text, code] of [
    ["select coalesce(cost_usd) from traces", "wrong_arguments"],
    ["select coalesce(cost_usd, 'x') from traces", "type_mismatch"],
    ["select coalesce(models, tools) from traces", "type_mismatch"],
  ] as const) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    assert.ok(!result.ok && result.error.code === code, `${text}: ${JSON.stringify(result)}`);
  }
});

test("each(list) reads a row once per distinct value of the list, one join per list", async () => {
  const result = await compiled(
    "select each(models) as model, each(tools) as tool, count(*) from traces where each(models) != 'x' group by model, tool",
  );
  assert.deepEqual(printed(result).params, [...BOUNDS, "x", 100]);
  assert.deepEqual(result.columns, [
    { name: "model", type: "text" },
    { name: "tool", type: "text" },
    { name: "count", type: "integer" },
  ]);
});

test("under a page filter of the list, each gives only the values the filter keeps", async () => {
  const result = await compiled(
    "select each(models) as model, count(*) from scores group by model",
    {
      filter: { models: ["a", "b"], and: [{ models: ["b"] }, { tools: ["t"] }] },
    },
  );
  assert.deepEqual(printed(result).params.slice(2, 5), ["a", "b", "t"]);
});

test("each needs a list column, and its value grouped or aggregated", async () => {
  for (const [text, code] of [
    ["select each(service_name) from traces", "type_mismatch"],
    ["select each('a') from traces", "wrong_arguments"],
    ["select each(models), count(*) from traces", "ungrouped_column"],
    ["select each(models) from sessions", "unknown_column"],
  ] as const) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    assert.ok(!result.ok && result.error.code === code, `${text}: ${JSON.stringify(result)}`);
  }
});

test("the prompts table reads the captured prompts, and the page filter keeps all of them", async () => {
  const result = await compiled(
    "select time_bucket('1 day', occurred_at) as day, coalesce(sum(context_tokens), 0) from prompts group by day",
    { filter: { models: ["a"] } },
  );
  assert.deepEqual(printed(result).params, [...BOUNDS, 0, 100]);
});

test("a window by known time applies to known_at of traces and scored_at of scores", async () => {
  const window = { from: new Date(FROM), to: new Date(TO), by: "known" as const };
  for (const [table, column] of [
    ["traces", "known_at"],
    ["scores", "scored_at"],
    ["events", "started_at"],
    ["prompts", "occurred_at"],
  ]) {
    const result = await compiled(`select count(*) from ${table}`, { window });
    assert.equal(result.query.window.by, "known", table);
    assert.match(printed(result).sql, new RegExp(`where "${column}" >= \\{p1:`), table);
  }
});

test("a console run reads up to consoleMaxWindowDays, an agent's run up to maxWindowDays", async () => {
  const window = (days: number) => ({ from: new Date(NOW.getTime() - days * DAY_MS), to: NOW });
  const long = window(RQL_LIMITS.consoleMaxWindowDays);
  assert.equal(RQL_LIMITS.consoleMaxWindowDays, 372);
  assert.ok(
    (
      await compileRql("select count(*) from traces", {
        now: NOW,
        content: "allowed",
        window: long,
        console: true,
      })
    ).ok,
  );
  const tooLong = await compileRql("select count(*) from traces", {
    now: NOW,
    content: "allowed",
    window: window(RQL_LIMITS.consoleMaxWindowDays + 1),
    console: true,
  });
  assert.ok(!tooLong.ok && tooLong.error.code === "invalid_window");
  const agent = await compileRql("select count(*) from traces", {
    now: NOW,
    content: "allowed",
    window: window(RQL_LIMITS.maxWindowDays + 1),
  });
  assert.ok(!agent.ok && agent.error.code === "invalid_window");
  assert.match(agent.ok ? "" : agent.error.message, /30 days/);
});
