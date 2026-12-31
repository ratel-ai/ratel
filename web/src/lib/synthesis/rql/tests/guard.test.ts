import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql, countRqlUsage } from "../compile";
import { printed } from "./test-support";

const NOW = new Date("2026-11-25T12:00:00.000Z");

async function refusal(text: string) {
  const result = await compileRql(text, { now: NOW, content: "allowed" });
  if (result.ok) assert.fail(`compiled: ${text}`);
  return result.error;
}

test("RQL has no dollar-quoted text", async () => {
  for (const text of [
    "select $$abc$$ from traces",
    "select $tag$abc$tag$ from traces",
    "select trace_id from traces where trace_id = $",
    "select count(*) from traces /* $$abc$$ */",
  ]) {
    assert.equal((await refusal(text)).code, "syntax_error", text);
  }
  const error = await refusal("select $$abc$$ from traces");
  assert.match(error.message, /\$/);
  assert.match(error.fix, /single quotes/);
  assert.deepEqual(error.at, { start: 7, end: 8 });
});

test("RQL has no escape strings", async () => {
  for (const text of [
    "select count(*) from traces where service_name = e'a\\nb'",
    "select count(*) from traces where service_name = E'abc'",
    "select count(*) from traces /* e'x' */",
  ]) {
    assert.equal((await refusal(text)).code, "postgres_syntax", text);
  }
  const error = await refusal("select e'x' from traces");
  assert.match(error.message, /escape strings/);
  assert.match(error.fix, /single quotes/);
  assert.deepEqual(error.at, { start: 7, end: 9 });
});

test("a $ and an e before a quote stay legal in quoted text, in a quoted name and in a -- comment", async () => {
  for (const text of [
    "select count(*) from traces where service_name = '$$ and $1 and e''x'",
    "select count(*) from traces where service_name = 'e' or service_name like '%e'",
    `select count(*) as "cost in $$" from traces`,
    `select count(*) as "e" from traces`,
    "select count(*) from traces -- costs $5, or $$, or e'x'\nwhere has_error",
    "select count(*) from traces /* costs 5 dollars */ where has_error",
    // A word that ends in e, directly before a quote, is a word and then a string.
    "select count(*) from traces where service_name like'a%'",
  ]) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    if (!result.ok) assert.fail(`${text}: ${result.error.code} ${result.error.message}`);
  }
  const value = await compileRql("select count(*) from traces where service_name = 'a $$ b'", {
    now: NOW,
    content: "allowed",
  });
  assert.ok(value.ok && printed(value).params.includes("a $$ b"));
});

test("a -- comment ends at each line end the parser reads, for the list and depth limits too", async () => {
  const items = Array.from({ length: 150 }, () => "'a'").join(", ");
  for (const end of ["\n", "\r", "\u2028", "\u2029"]) {
    const list = `select count(*) from traces -- note${end}where trace_id in (${items})`;
    assert.equal((await refusal(list)).code, "too_many_items", JSON.stringify(end));
    const deep = `select count(*) from traces -- note${end}where ${"(".repeat(300)}has_error${")".repeat(300)}`;
    assert.equal((await refusal(deep)).code, "syntax_error", JSON.stringify(end));
  }
});

test("a parameter keeps its own refusal", async () => {
  const error = await refusal("select trace_id from traces where trace_id = $1");
  assert.equal(error.code, "postgres_syntax");
  assert.match(error.message, /no parameters \(\$1\)/);
});

test("countRqlUsage skips a text the guard refuses", async () => {
  const good = "select sum(cost_usd) from traces";
  const counted = await countRqlUsage([
    good,
    "select avg(duration_ms) from traces where service_name = $$x$$",
    "select avg(duration_ms) from traces where service_name = e'x'",
    "select avg(duration_ms) from traces; select 1",
    `select avg(duration_ms) from traces where trace_id in (${Array.from({ length: 101 }, () => "'a'").join(", ")})`,
  ]);
  assert.deepEqual(counted, await countRqlUsage([good]));
});

test("a number has digits and one point only: a letter or _ directly after it is refused", async () => {
  for (const number of [
    "1_000",
    "0x1F",
    "0b11",
    "0o17",
    "1e3",
    "1.e3",
    "1e400",
    "1.5e3",
    "2.5e-3",
  ]) {
    for (const text of [
      `select sum(input_tokens) / ${number} from traces`,
      `select sum(input_tokens) / ${number} as v from traces`,
      `select count(*) from traces where duration_ms > ${number}`,
      `select count(*) from traces limit ${number}`,
    ]) {
      const error = await refusal(text);
      assert.equal(error.code, "invalid_literal", text);
      assert.match(error.message, /letter or _/, text);
      assert.match(error.fix, /digits/, text);
      assert.ok(error.at && text.slice(error.at.start).startsWith(number.slice(0, 1)), text);
    }
  }
  const error = await refusal("select sum(input_tokens) / 1_000 from traces");
  assert.deepEqual(error.at, { start: 27, end: 32 });
});

test("the numbers RQL has still compile, and a digit in a name, text or comment is no number", async () => {
  for (const [text, value] of [
    ["select sum(input_tokens) / 1000 from traces", 1000],
    ["select sum(cost_usd) * 1.5 from traces", 1.5],
    ["select sum(cost_usd) * .25 from traces", 0.25],
    ["select sum(cost_usd) * 1. from traces", 1],
    ["select sum(cost_usd)*-0.5 from traces", -0.5],
    ["select sum(cost_usd) / 1000 as per_1k from traces", 1000],
    ["select sum(cost_usd) / 1000 as_k from traces", 1000],
  ] as const) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    if (!result.ok) assert.fail(`${text}: ${result.error.code} ${result.error.message}`);
    assert.ok(printed(result).params.includes(value), text);
  }
  for (const text of [
    "select p95(duration_ms) as p95_ms from traces",
    `select count(*) as "1_000 or 1e3" from traces`,
    "select count(*) from traces where service_name = '0x1F' or service_name like '1e3%'",
    "select count(*) from traces -- the 1st, 1e3 or 1_000\nwhere has_error",
    "select count(*) from traces /* the 1st 1000, or 1e3 */ where has_error",
    "select count(*) from traces where time_bucket('1 hour', started_at) is not null",
  ]) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    if (!result.ok) assert.fail(`${text}: ${result.error.code} ${result.error.message}`);
  }
});
