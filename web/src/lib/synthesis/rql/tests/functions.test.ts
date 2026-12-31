import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql } from "../compile";
import { chTime, printed } from "./test-support";

const NOW = new Date("2026-11-25T12:00:00.000Z");
const FROM = "2026-11-24T12:00:00.000Z";
const TO = "2026-11-25T12:00:00.000Z";

/** The values the print binds after the window, before the LIMIT: each literal of the text. */
async function selected(text: string): Promise<{ params: unknown[] }> {
  const result = await compileRql(text, { now: NOW, content: "allowed" });
  if (!result.ok) assert.fail(`${result.error.code}: ${result.error.message}`);
  const { params } = printed(result);
  assert.deepEqual(params.slice(0, 2), [chTime(FROM), chTime(TO)]);
  return { params: params.slice(2, -1) };
}

test("count(*), count(x), count(distinct x) and count_distinct(x)", async () => {
  assert.deepEqual(
    await selected(
      "select count(*), count(model), count(distinct model), count_distinct(trace_id) from events",
    ),
    {
      params: [],
    },
  );
});

test("count_if(condition) counts the rows where the condition is true", async () => {
  const result = await compileRql(
    "select trace_id, count_if(status = 'error') as failed from events group by trace_id having failed >= 5",
    { now: NOW, content: "allowed" },
  );
  if (!result.ok) assert.fail(`${result.error.code}: ${result.error.message}`);
  assert.deepEqual(result.columns.at(1), { name: "failed", type: "integer" });
});

test("count_if takes one condition, never a number or an aggregate", async () => {
  for (const [text, code] of [
    ["select count_if(duration_ms) from traces", "type_mismatch"],
    ["select count_if(has_error, root_error) from traces", "wrong_arguments"],
    ["select count_if(count(*) > 1) from traces", "aggregate_misuse"],
    ["select trace_id from traces where count_if(has_error) > 0", "aggregate_misuse"],
  ] as const) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    assert.ok(!result.ok && result.error.code === code, `${text}: ${JSON.stringify(result)}`);
  }
});

test("countif is refused with count_if as the fix", async () => {
  const result = await compileRql("select countif(has_error) from traces", {
    now: NOW,
    content: "allowed",
  });
  assert.ok(!result.ok);
  assert.equal(result.error.code, "unknown_function");
  assert.equal(result.error.fix, "Use count_if(condition).");
});

test("rate(condition) * count(*) is count_if(condition), in either order", async () => {
  assert.deepEqual(
    await selected(
      "select rate(has_error) * count(*), count(*) * rate(has_error), rate(has_error) * count(trace_id), rate(has_error) / count(*) from traces",
    ),
    {
      params: [],
    },
  );
});

test("sum, avg, min and max", async () => {
  const result = await compileRql(
    "select sum(input_tokens), sum(cost_usd), avg(duration_ms), min(started_at), max(service_name) from traces",
    { now: NOW, content: "allowed" },
  );
  assert.ok(result.ok);
  assert.deepEqual(
    result.columns.map((column) => column.type),
    ["integer", "number", "number", "timestamp", "text"],
  );
});

test("p50, p90, p95 and p99 are interpolated percentiles", async () => {
  assert.deepEqual(
    await selected(
      "select p50(duration_ms), p90(duration_ms), p95(cost_usd), p99(input_tokens) from traces",
    ),
    {
      params: [],
    },
  );
});

test("percentile(x, fraction) prints the checked fraction as a constant", async () => {
  assert.deepEqual(
    await selected("select percentile(duration_ms, 0.75), percentile(duration_ms, 1) from traces"),
    {
      params: [],
    },
  );
});

test("time_bucket takes a canonical interval", async () => {
  const result = await compileRql(
    "select time_bucket('15 Minutes', started_at) as at, count(*) from traces group by at order by at",
    { now: NOW, content: "allowed" },
  );
  assert.ok(result.ok);
  assert.deepEqual(printed(result).params, [chTime(FROM), chTime(TO), 100]);
  assert.deepEqual(result.columns[0], { name: "at", type: "timestamp" });
  for (const bucket of ["1 minute", "1 hour", "2 hours", "1 day", "1 week"]) {
    assert.ok(
      (
        await compileRql(`select time_bucket('${bucket}', started_at) from traces`, {
          now: NOW,
          content: "allowed",
        })
      ).ok,
    );
  }
});

test("contains tests models, tools, agents and mcp_servers", async () => {
  assert.deepEqual(
    await selected(
      "select contains(models, 'gpt-4o'), contains(tools, 'search'), contains(agents, 'planner'), contains(mcp_servers, 'github') from traces",
    ),
    {
      params: ["gpt-4o", "search", "planner", "github"],
    },
  );
  const filtered = await compileRql(
    "select trace_id from traces where contains(models, 'gpt-4o')",
    {
      now: NOW,
      content: "allowed",
    },
  );
  assert.ok(filtered.ok);
  assert.ok(printed(filtered).params.includes("gpt-4o"));
});

test("attributes['key'] reads one attribute as text", async () => {
  assert.deepEqual(
    await selected(
      "select attributes['gen_ai.tool.name'] from events where attributes['error.type'] = '500'",
    ),
    {
      params: ["gen_ai.tool.name", "error.type", "500"],
    },
  );
  const result = await compileRql("select attributes['gen_ai.tool.name'] from events", {
    now: NOW,
    content: "allowed",
  });
  assert.ok(result.ok);
  assert.deepEqual(result.columns, [{ name: "gen_ai.tool.name", type: "text" }]);
});

test("a function that is not RQL, or wrong arguments, are refused with a fix", async () => {
  const cases: [string, string, RegExp][] = [
    ["select date_trunc('hour', started_at) from traces", "unknown_function", /time_bucket/],
    [
      "select jsonb_extract_path_text(attributes, 'k') from events",
      "unknown_function",
      /attributes\['key'\]/,
    ],
    [
      "select percentile_cont(0.5) within group (order by duration_ms) from traces",
      "postgres_syntax",
      /p95/,
    ],
    ["select cuont(*) from traces", "unknown_function", /Did you mean count\?/],
    ["select sum(model) from events", "type_mismatch", /type/],
    ["select avg(distinct duration_ms) from traces", "wrong_arguments", /count\(distinct x\)/],
    ["select percentile(duration_ms, 2) from traces", "wrong_arguments", /0 to 1/],
    [
      "select percentile(duration_ms) from traces",
      "wrong_arguments",
      /percentile\(number, fraction\)/,
    ],
    ["select time_bucket('1 fortnight', started_at) from traces", "wrong_arguments", /'1 hour'/],
    ["select time_bucket('1 hour', model) from events", "type_mismatch", /timestamp/],
    ["select contains(model, 'x') from events", "type_mismatch", /text_list/],
    ["select models['x'] from traces", "wrong_arguments", /contains/],
    ["select attributes[model] from events", "wrong_arguments", /single quotes/],
    ["select count(sum(cost_usd)) from traces", "aggregate_misuse", /aggregate/],
  ];
  for (const [text, code, fix] of cases) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    assert.ok(!result.ok, text);
    assert.equal(result.error.code, code, text);
    assert.match(result.error.fix, fix, text);
  }
});

test("tasks is a list of the trace and of the score: contains filters it, each groups it (RTL-397)", async () => {
  for (const table of ["traces", "scores"]) {
    const filtered = await compileRql(
      `select each(tasks) as task, count(*) from ${table} where contains(tasks, 'checkout') group by task`,
      { now: NOW, content: "allowed" },
    );
    assert.ok(filtered.ok, table);
    assert.ok(printed(filtered).params.includes("checkout"), table);
  }
  const typed = await compileRql("select tasks from traces", { now: NOW, content: "allowed" });
  assert.ok(typed.ok);
  assert.deepEqual(typed.columns, [{ name: "tasks", type: "text_list" }]);
});
