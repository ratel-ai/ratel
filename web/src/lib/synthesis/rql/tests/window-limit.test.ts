import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql, RQL_LIMITS } from "../compile";
import { chTime, printed } from "./test-support";

const NOW = new Date("2026-11-25T12:00:00.000Z");

test("the default window is the last defaultWindowHours before now", async () => {
  const result = await compileRql("select trace_id from traces", { now: NOW, content: "allowed" });
  assert.ok(result.ok);
  const hours = (Date.parse(result.window.to) - Date.parse(result.window.from)) / 3_600_000;
  assert.equal(hours, RQL_LIMITS.defaultWindowHours);
  assert.equal(result.window.to, NOW.toISOString());
  assert.deepEqual(printed(result).params.slice(0, 2), [
    chTime(result.window.from),
    chTime(result.window.to),
  ]);
});

test("a window the caller gives is the first two parameters", async () => {
  const window = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-11-08T00:00:00Z") };
  const result = await compileRql("select trace_id from traces", {
    now: NOW,
    content: "allowed",
    window,
  });
  assert.ok(result.ok);
  assert.deepEqual(result.window, {
    from: "2026-11-01T00:00:00.000Z",
    to: "2026-11-08T00:00:00.000Z",
  });
  assert.deepEqual(printed(result).params, [
    "2026-11-01 00:00:00.000",
    "2026-11-08 00:00:00.000",
    100,
  ]);
});

test("a reversed, empty or invalid window is refused", async () => {
  const at = new Date("2026-11-01T00:00:00Z");
  for (const window of [
    { from: at, to: at },
    { from: new Date("2026-11-02T00:00:00Z"), to: at },
    { from: new Date("not a date"), to: at },
  ]) {
    const result = await compileRql("select trace_id from traces", {
      now: NOW,
      content: "allowed",
      window,
    });
    assert.ok(!result.ok && result.error.code === "invalid_window");
  }
});

test("a time filter in WHERE narrows inside the window, and never widens it", async () => {
  const result = await compileRql("select trace_id from traces where started_at >= '2020-01-01'", {
    now: NOW,
    content: "allowed",
  });
  assert.ok(result.ok);
  // The window stays the first two parameters; the condition is one more, inside it.
  assert.deepEqual(printed(result).params.slice(0, 3), [
    chTime(result.window.from),
    chTime(result.window.to),
    "2020-01-01 00:00:00.000",
  ]);
});

test("a query without LIMIT gets defaultLimit", async () => {
  const result = await compileRql("select trace_id from traces", { now: NOW, content: "allowed" });
  assert.ok(result.ok);
  assert.equal(result.limit, RQL_LIMITS.defaultLimit);
  const print = printed(result);
  assert.equal(print.params[print.limitParam], RQL_LIMITS.defaultLimit);
});

test("the LIMIT is its own parameter, never shared with a literal of equal value", async () => {
  const result = await compileRql(
    "select trace_id from traces where duration_ms = 100 and input_tokens = 7 limit 100",
    { now: NOW, content: "allowed" },
  );
  assert.ok(result.ok);
  const print = printed(result);
  assert.match(print.sql, /"duration_ms" = \{p3:/);
  assert.match(print.sql, / limit \{p5:Int64\}$/);
  assert.equal(print.limitParam, 4);
  assert.deepEqual(print.params.slice(2), [100, 7, 100]);
});

test("a LIMIT above maxLimit is lowered to maxLimit", async () => {
  const result = await compileRql(`select trace_id from traces limit ${RQL_LIMITS.maxLimit + 1}`, {
    now: NOW,
    content: "allowed",
  });
  assert.ok(result.ok);
  assert.equal(result.limit, RQL_LIMITS.maxLimit);
  const print = printed(result);
  assert.equal(print.params[print.limitParam], RQL_LIMITS.maxLimit);
});

test("a LIMIT that is not a whole number of rows is refused", async () => {
  for (const limit of ["-1", "2.5", "'10'", "all_rows", "1 + 1"]) {
    const result = await compileRql(`select trace_id from traces limit ${limit}`, {
      now: NOW,
      content: "allowed",
    });
    assert.ok(!result.ok, limit);
    assert.ok(
      ["invalid_limit", "syntax_error"].includes(result.error.code),
      `${limit}: ${result.error.code}`,
    );
  }
});

test("sessions group the traces of the window by session, before the outer filter", async () => {
  const result = await compileRql(
    "select session_id, trace_count from sessions where cost_usd > 1 order by trace_count desc limit 10",
    { now: NOW, content: "allowed" },
  );
  assert.ok(result.ok);
  assert.equal(result.table, "sessions");
});

test("users group the traces of the window by end user, and aggregate over the users", async () => {
  const result = await compileRql("select count(*), avg(session_count) from users", {
    now: NOW,
    content: "allowed",
  });
  assert.ok(result.ok);
});

test("an agent's window over maxWindowDays by the tolerance is read whole, a longer one is refused", async () => {
  const compile = (overMs: number, console = false) => {
    const days = console ? RQL_LIMITS.consoleMaxWindowDays : RQL_LIMITS.maxWindowDays;
    const from = new Date(NOW.getTime() - days * 86_400_000 - overMs);
    return compileRql("select trace_id from traces", {
      now: NOW,
      content: "allowed",
      window: { from, to: NOW },
      console,
    }).then((result) => ({ result, from }));
  };
  const tolerance = RQL_LIMITS.agentWindowToleranceMinutes * 60_000;
  for (const over of [0, 1_000, tolerance]) {
    const { result, from } = await compile(over);
    assert.ok(result.ok);
    assert.equal(result.window.from, from.toISOString());
  }
  const { result: longer } = await compile(tolerance + 1);
  assert.ok(!longer.ok);
  assert.equal(longer.error.code, "invalid_window");
  assert.equal(longer.error.message, "The window is longer than 30 days.");
  assert.match(longer.error.fix, /at most 30 days/);
  // A console run has no plan-to-call gap: its limit is exact.
  assert.equal((await compile(0, true)).result.ok, true);
  assert.equal((await compile(1, true)).result.ok, false);
});
