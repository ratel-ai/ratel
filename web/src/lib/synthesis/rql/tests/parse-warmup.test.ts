import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ParseWorker } from "../adapters/parse-worker";
import { makeRqlParseWorker, RQL_WARMUP_TEXTS } from "../adapters/pgsql-ast-parser";
import { RQL_LIMITS } from "../compile";
import { compileQuery } from "../domain/compile";

/**
 * The root cause of valid short queries refused at `parseTimeoutMs`: a new worker loaded the
 * grammar but never ran it, so its first parse ran on cold code, 10 to 20 times slower than a warm
 * one, and the deadline counted it. A worker now parses `warmup` texts before it says it is ready.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");
const COLD = fileURLToPath(new URL("./fixtures/cold-parser.cjs", import.meta.url));

/** The query of the Vibiz investigation: per-run counts with count_if, kept by HAVING. */
const VIBIZ_QUERY =
  "select trace_id, count(*) as events, count_if(type = 'tool_call') as tool_calls, " +
  "count_if(status = 'error') as errors from events group by trace_id " +
  "having count_if(status = 'error') > 0 order by errors desc limit 50";

test("a cold worker with no warm-up passes the deadline on its first parse", async () => {
  const worker = new ParseWorker<number>({ module: COLD, entry: "parse" });
  try {
    await worker.warm();
    assert.deepEqual(await worker.parse("abc", RQL_LIMITS.parseTimeoutMs), {
      ok: false,
      timedOut: true,
    });
  } finally {
    worker.close();
  }
});

test("a worker parses its warm-up texts before it is ready: the first parse is warm", async () => {
  const worker = new ParseWorker<number>({ module: COLD, entry: "parse", warmup: ["select 1"] });
  try {
    await worker.warm();
    const parsed = await worker.parse("abc", RQL_LIMITS.parseTimeoutMs);
    assert.ok(parsed.ok, JSON.stringify(parsed));
    assert.equal(parsed.value, 3);
  } finally {
    worker.close();
  }
});

test("a warm-up text that does not parse does not stop the worker", async () => {
  const worker = new ParseWorker<number>({
    module: fileURLToPath(new URL("./fixtures/slow-parser.cjs", import.meta.url)),
    entry: "parse",
    warmup: ["fail"],
  });
  try {
    assert.equal(await worker.warm(), true);
    const parsed = await worker.parse("abc", RQL_LIMITS.parseTimeoutMs);
    assert.ok(parsed.ok && parsed.value === 3);
  } finally {
    worker.close();
  }
});

test("the warm-up texts of RQL cover count_if, GROUP BY and HAVING", () => {
  const all = RQL_WARMUP_TEXTS.join(" ").toLowerCase();
  for (const part of ["count_if(", "group by", "having", "order by", " in (", "between"]) {
    assert.ok(all.includes(part), part);
  }
});

test("the Vibiz-shaped query parses well under the limit on a cold RQL worker", async () => {
  const worker = makeRqlParseWorker();
  try {
    await worker.warm();
    const parsed = await worker.parse(VIBIZ_QUERY, RQL_LIMITS.parseTimeoutMs);
    assert.ok(parsed.ok, JSON.stringify(parsed));
    // A warm parse of this text takes a few ms; a cold one took 15 to 50 ms on an idle machine.
    assert.ok(
      (parsed.parseMs ?? Number.POSITIVE_INFINITY) < RQL_LIMITS.parseTimeoutMs / 25,
      `${parsed.parseMs?.toFixed(1)} ms`,
    );
  } finally {
    worker.close();
  }
});

test("a timed-out parse tells the user what to change", async () => {
  const result = await compileQuery(
    "select count(*) from traces",
    async () => ({ ok: false, timedOut: true, message: "it takes more than 250 ms to read" }),
    { now: NOW },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, "syntax_error");
  assert.match(result.error.fix ?? "", /IN \(/);
  assert.match(result.error.fix ?? "", /parentheses/);
  assert.match(result.error.fix ?? "", /60 seconds/);
});
