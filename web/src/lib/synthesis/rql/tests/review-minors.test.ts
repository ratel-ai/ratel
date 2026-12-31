import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql, RQL_LIMITS } from "../compile";
import { compileQuery } from "../domain/compile";
import { printed } from "./test-support";

/** The small findings of the review of the RQL core: each one a refusal or a fixed answer. */

const NOW = new Date("2026-11-25T12:00:00.000Z");

async function refused(text: string) {
  const result = await compileRql(text, { now: NOW, content: "allowed" });
  assert.ok(!result.ok, `${text.slice(0, 80)} compiled`);
  return result.error;
}

test("an expression deeper than maxExpressionDepth is a syntax_error, not a thrown RangeError", async () => {
  const nots = `select count(*) from traces where ${"not ".repeat(900)}true`;
  assert.equal((await refused(nots)).code, "syntax_error");
  const ors = `select count(*) from traces where true${" or true".repeat(400)}`;
  assert.equal((await refused(ors)).code, "syntax_error");
  const parens = `select count(*) from traces where ${"(".repeat(RQL_LIMITS.maxExpressionDepth + 1)}true${")".repeat(RQL_LIMITS.maxExpressionDepth + 1)}`;
  const error = await refused(parens);
  assert.equal(error.code, "syntax_error");
  assert.match(error.message, new RegExp(`${RQL_LIMITS.maxExpressionDepth}`));
  assert.ok(
    (
      await compileRql(`select count(*) from traces where ${"not ".repeat(20)}true`, {
        now: NOW,
        content: "allowed",
      })
    ).ok,
  );
});

test("a function named as an Object property gets a text fix, not a function", async () => {
  for (const name of ["constructor", "__proto__", "tostring", "hasOwnProperty", "valueOf"]) {
    const error = await refused(`select ${name}(duration_ms) from traces`);
    assert.equal(error.code, "unknown_function");
    assert.equal(typeof error.fix, "string", name);
    assert.doesNotMatch(error.fix, /native code/, name);
  }
});

test("a week of time_bucket starts on Monday", async () => {
  const result = await compileRql(
    "select time_bucket('1 week', started_at) as week, count(*) from traces group by week",
    { now: NOW, content: "allowed" },
  );
  assert.ok(result.ok);
  // The origin of the buckets, in Unix milliseconds: a Monday at midnight UTC.
  const origin = /\((\d+) \+ floor\(/.exec(printed(result).sql)?.[1];
  assert.ok(origin);
  const day = new Date(Number(origin));
  assert.equal(day.getUTCDay(), 1);
  assert.equal(day.getUTCHours(), 0);
});

test("a timestamp that does not exist on the calendar is refused, not moved", async () => {
  for (const text of [
    "2026-02-30",
    "2026-11-31",
    "2026-13-01",
    "2026-11-26T24:00:00Z",
    "2026-11-26T10:60:00Z",
  ]) {
    const error = await refused(`select trace_id from traces where started_at > '${text}'`);
    assert.equal(error.code, "invalid_literal", text);
  }
  assert.ok(
    (
      await compileRql("select trace_id from traces where started_at > '2028-02-29'", {
        now: NOW,
        content: "allowed",
      })
    ).ok,
  );
});

test("an aggregate over an alias of an aggregate is refused", async () => {
  const error = await refused(
    "select service_name, count(*) as n from traces group by service_name having sum(n) > 1",
  );
  assert.equal(error.code, "aggregate_misuse");
  assert.ok(
    (
      await compileRql(
        "select service_name, count(*) as n from traces group by service_name having n > 1",
        {
          now: NOW,
          content: "allowed",
        },
      )
    ).ok,
  );
});

test("each output column has a name no other column has", async () => {
  const result = await compileRql("select trace_id a, trace_id a, trace_id a_2 from traces", {
    now: NOW,
    content: "allowed",
  });
  assert.ok(result.ok);
  const names = result.columns.map(({ name }) => name);
  assert.equal(new Set(names).size, names.length, names.join(", "));
  assert.deepEqual(names.slice(0, 1), ["a"]);
  assert.equal(names[2], "a_2", "a name the query gives is kept");
});

test("a RangeError that is not a stack overflow is not hidden as a syntax_error", async () => {
  const throwing = async () => {
    throw new RangeError("Invalid time value");
  };
  await assert.rejects(
    compileQuery("select trace_id from traces", throwing, { now: NOW, content: "allowed" }),
    /Invalid time value/,
  );
});
