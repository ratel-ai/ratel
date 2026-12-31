import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type ParserEvent, ParseWorker } from "../adapters/parse-worker";
import {
  makeRqlParseWorker,
  RQL_WARMUP_TEXTS,
  reportParserEvents,
} from "../adapters/pgsql-ast-parser";
import { compileQuery } from "../domain/compile";

/**
 * The root cause of valid short queries refused at `parseTimeoutMs`: a new worker loaded the
 * grammar but never ran it, so its first parse ran on cold code, 10 to 20 times slower than a warm
 * one, and the deadline counted it. A worker now parses `warmup` texts before it says it is ready.
 *
 * The tests count what a worker parsed. They give a parse no deadline (`NO_DEADLINE_MS`): a deadline
 * is wall time, so a thread that the machine holds passes it. `parse-bound.test.ts` tests it.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");
const COUNTING = fileURLToPath(new URL("./fixtures/counting-parser.cjs", import.meta.url));
/** The longest time a timer takes. */
const NO_DEADLINE_MS = 2 ** 31 - 1;

/** A query of a real investigation: per-run counts with count_if, kept by HAVING. */
const PER_RUN_COUNTS_QUERY =
  "select trace_id, count(*) as events, count_if(type = 'tool_call') as tool_calls, " +
  "count_if(status = 'error') as errors from events group by trace_id " +
  "having count_if(status = 'error') > 0 order by errors desc limit 50";

test("a worker with no warm-up is ready with a cold grammar: the first parse is the first it runs", async () => {
  const worker = new ParseWorker<number>({ module: COUNTING, entry: "parse" });
  try {
    await worker.warm();
    const parsed = await worker.parse("abc", NO_DEADLINE_MS);
    assert.ok(parsed.ok, JSON.stringify(parsed));
    assert.equal(parsed.value, 0, "texts the grammar ran on before");
  } finally {
    worker.close();
  }
});

test("a worker parses its warm-up texts before it is ready: the first parse is warm", async () => {
  const warmup = ["select 1", "select 2"];
  const worker = new ParseWorker<number>({ module: COUNTING, entry: "parse", warmup });
  try {
    await worker.warm();
    const parsed = await worker.parse("abc", NO_DEADLINE_MS);
    assert.ok(parsed.ok, JSON.stringify(parsed));
    assert.equal(parsed.value, warmup.length, "texts the grammar ran on before");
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
    const parsed = await worker.parse("abc", NO_DEADLINE_MS);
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

test("a worker says how many warm-up texts it parsed before it was ready", async () => {
  const started = async (warmup?: string[]) => {
    const events: ParserEvent[] = [];
    const worker = new ParseWorker<number>({
      module: fileURLToPath(new URL("./fixtures/slow-parser.cjs", import.meta.url)),
      entry: "parse",
      ...(warmup ? { warmup } : {}),
      onEvent: (event) => events.push(event),
    });
    try {
      await worker.warm();
      return events.find((event) => event.kind === "ready");
    } finally {
      worker.close();
    }
  };
  assert.equal((await started())?.warmedTexts, 0);
  // A text that does not parse ran the grammar too: it counts.
  assert.equal((await started(["abc", "fail", "abcd"]))?.warmedTexts, 3);
});

test("the RQL worker parses the per-run counts query after it parsed its warm-up texts", async () => {
  const events: ParserEvent[] = [];
  reportParserEvents((event) => events.push(event));
  const worker = makeRqlParseWorker();
  try {
    await worker.warm();
    const ready = events.find((event) => event.kind === "ready");
    assert.ok(ready, "the worker said it is ready");
    assert.ok(
      ready.warmedTexts >= RQL_WARMUP_TEXTS.length,
      `${ready.warmedTexts} warm-up texts parsed before ready`,
    );
    const parsed = await worker.parse(PER_RUN_COUNTS_QUERY, NO_DEADLINE_MS);
    assert.ok(parsed.ok, JSON.stringify(parsed));
  } finally {
    worker.close();
  }
});

test("a timed-out parse tells the user what to change", async () => {
  const result = await compileQuery(
    "select count(*) from traces",
    async () => ({ ok: false, timedOut: true, message: "it takes more than 250 ms to read" }),
    { now: NOW, content: "allowed" },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, "syntax_error");
  assert.match(result.error.fix ?? "", /IN \(/);
  assert.match(result.error.fix ?? "", /parentheses/);
  assert.match(result.error.fix ?? "", /60 seconds/);
});
