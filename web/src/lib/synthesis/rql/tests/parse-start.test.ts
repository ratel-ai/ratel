import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ParsePool } from "../adapters/parse-pool";
import { type ParserEvent, ParseWorker } from "../adapters/parse-worker";
import {
  makeRqlParseWorker,
  parseSqlInProcess,
  RQL_WARMUP_TEXTS,
} from "../adapters/pgsql-ast-parser";
import { RQL_LIMITS } from "../domain/limits";
import { ParseBudget } from "../domain/parse-budget";

/**
 * The root cause of "the parser did not start in time" in production: on a new task with half a
 * CPU, a worker took longer than its fixed start limit. The worker was stopped, and each parse
 * failed for 30 s. A late worker is now kept and used once it is ready, a parse with no ready
 * worker runs in this process, and a failed start is tried again after a delay that grows.
 */

const SLOW_START = fileURLToPath(new URL("./fixtures/slow-start-parser.cjs", import.meta.url));
const FAST = fileURLToPath(new URL("./fixtures/slow-parser.cjs", import.meta.url));
const BROKEN = fileURLToPath(new URL("./fixtures/broken-parser.cjs", import.meta.url));

/** The fixture parsers give the length of the text: the in-process parse gives its negative. */
const inProcess = (text: string) => ({ ok: true as const, value: -text.length });

function recorder() {
  const events: ParserEvent[] = [];
  return { events, onEvent: (event: ParserEvent) => events.push(event) };
}

function pool(
  makeWorker: () => ParseWorker<number>,
  options: { onEvent?: (e: ParserEvent) => void } = {},
) {
  return new ParsePool<number>({
    workers: 1,
    makeWorker,
    queueMax: 64,
    queuePerProject: 16,
    queueWaitMs: 5_000,
    budget: new ParseBudget({ budgetMs: 60_000, windowMs: 60_000, now: () => performance.now() }),
    rememberMs: 0,
    fallback: inProcess,
    ...options,
  });
}

test("a worker that is ready after the start limit is kept, and takes the next parse", async () => {
  const { events, onEvent } = recorder();
  const worker = new ParseWorker<number>({
    module: SLOW_START,
    entry: "parse",
    startMs: 100,
    onEvent,
  });
  try {
    const started = performance.now();
    const first = await worker.parse("abc", 1_000);
    assert.ok(!first.ok && "unavailable" in first, JSON.stringify(first));
    assert.ok(performance.now() - started < 500, "the parse waits no longer than the start limit");
    assert.equal(await worker.warm(), true, "the late worker finishes its start");
    const second = await worker.parse("abcd", 1_000);
    assert.ok(second.ok && second.value === 4, JSON.stringify(second));
    const kinds = events.map((event) => event.kind);
    assert.deepEqual(kinds.slice(0, 2), ["late", "ready"]);
    assert.equal(kinds.filter((kind) => kind === "start_failed").length, 0);
    const ready = events.find((event) => event.kind === "ready");
    assert.ok(ready?.kind === "ready" && ready.slow, "a start over the limit is slow");
  } finally {
    worker.close();
  }
});

test("a parse after a late wait does not wait again: it is unavailable at once until the worker is ready", async () => {
  const worker = new ParseWorker<number>({ module: SLOW_START, entry: "parse", startMs: 100 });
  try {
    await worker.parse("abc", 1_000);
    const started = performance.now();
    const second = await worker.parse("abc", 1_000);
    assert.ok(!second.ok && "unavailable" in second);
    assert.ok(performance.now() - started < 50, `${(performance.now() - started).toFixed(0)} ms`);
  } finally {
    worker.close();
  }
});

test("the pool parses in this process when no worker is ready, and says so", async () => {
  const { events, onEvent } = recorder();
  const parses = pool(
    () => new ParseWorker<number>({ module: SLOW_START, entry: "parse", startMs: 50, onEvent }),
    { onEvent },
  );
  try {
    const started = performance.now();
    assert.deepEqual(await parses.parse("p1", "abc", 1_000), { ok: true, value: -3 });
    assert.ok(performance.now() - started < 400, `${(performance.now() - started).toFixed(0)} ms`);
    const fallback = events.find((event) => event.kind === "fallback");
    assert.ok(fallback?.kind === "fallback");
    assert.equal(fallback.project, "p1");
    // Once the worker is ready, the parse runs in it again.
    assert.equal(await parses.warm(), true);
    assert.deepEqual(await parses.parse("p1", "abc", 1_000), { ok: true, value: 3 });
  } finally {
    parses.close();
  }
});

test("the pool parses in this process when the parser package does not load", async () => {
  const parses = pool(() => new ParseWorker<number>({ module: BROKEN, entry: "parse" }));
  try {
    for (let i = 0; i < 3; i += 1) {
      assert.deepEqual(await parses.parse("p", "abcd", 1_000), { ok: true, value: -4 });
    }
  } finally {
    parses.close();
  }
});

test("a caller can refuse the in-process parse: it gets unavailable", async () => {
  const parses = pool(() => new ParseWorker<number>({ module: BROKEN, entry: "parse" }));
  try {
    const parsed = await parses.parse("p", "abcd", 1_000, true, false);
    assert.ok(!parsed.ok && "unavailable" in parsed);
  } finally {
    parses.close();
  }
});

test("a failed start blocks no parse for 30 s: it is tried again after a delay that grows", async () => {
  const { events, onEvent } = recorder();
  const worker = new ParseWorker<number>({
    module: BROKEN,
    entry: "parse",
    restartFirstMs: 50,
    restartMaxMs: 150,
    onEvent,
  });
  try {
    const failedStarts = () => events.filter((event) => event.kind === "start_failed");
    await worker.parse("abc", 100);
    assert.equal(failedStarts().length, 1);
    // In the delay: no new start.
    await worker.parse("abc", 100);
    assert.equal(failedStarts().length, 1);
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await worker.parse("abc", 100);
    }
    const delays = failedStarts().map((event) =>
      event.kind === "start_failed" ? event.retryInMs : 0,
    );
    assert.deepEqual(delays, [50, 100, 150, 150, 150]);
  } finally {
    worker.close();
  }
});

test("the spare starts after the first worker is ready, not at the same time", async () => {
  const { events, onEvent } = recorder();
  const worker = new ParseWorker<number>({ module: FAST, entry: "parse", onEvent });
  try {
    const parsed = worker.parse("abc", 1_000);
    assert.equal(worker.starting(), 1, "one worker starts before the first is ready");
    await parsed;
    assert.equal(await worker.warm(), true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(events.filter((event) => event.kind === "ready").length, 2);
  } finally {
    worker.close();
  }
});

test("the worker measures its own start: a held server thread makes no late start", async () => {
  const { events, onEvent } = recorder();
  const worker = new ParseWorker<number>({ module: FAST, entry: "parse", startMs: 100, onEvent });
  try {
    const parsed = worker.parse("abc", 1_000);
    // The thread is held past the start limit while the worker loads.
    const until = performance.now() + 400;
    while (performance.now() < until) {}
    const result = await parsed;
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.value, 3);
    assert.equal(events.filter((event) => event.kind === "late").length, 0);
    const ready = events.find((event) => event.kind === "ready");
    assert.ok(ready?.kind === "ready");
    assert.ok(ready.startMs < 400, `the worker took ${ready.startMs.toFixed(0)} ms`);
  } finally {
    worker.close();
  }
});

test("the start limits are the constants of the limits file", () => {
  assert.equal(RQL_LIMITS.parseStartMs, 2_000);
  assert.equal(RQL_LIMITS.parseStartGiveUpMs, 60_000);
  assert.equal(RQL_LIMITS.parseRestartFirstMs, 1_000);
  assert.equal(RQL_LIMITS.parseRestartMaxMs, 30_000);
});

test("the parse in the server's process gives the same tree as the parse in a worker", async () => {
  const worker = makeRqlParseWorker();
  const texts = [
    ...RQL_WARMUP_TEXTS,
    "select service_name, count(*) from traces where has_error group by 1 order by 2 desc limit 5",
    "select nope from",
  ];
  try {
    await worker.warm();
    for (const text of texts) {
      const inWorker = await worker.parse(text, 5_000);
      const inProcess = parseSqlInProcess(text);
      assert.equal(inProcess.ok, inWorker.ok, text);
      if (inProcess.ok && inWorker.ok) {
        assert.deepEqual(asJson(inProcess.value), asJson(inWorker.value), text);
      } else {
        assert.ok("message" in inProcess && "message" in inWorker);
        assert.equal(inProcess.message, inWorker.message);
      }
    }
  } finally {
    worker.close();
  }
});

/** The data of a value: a structured clone keeps an undefined field, JSON drops it. */
function asJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

test("a text that a ready worker took and gave no answer for is not parsed in process", async () => {
  const parses = pool(() => new ParseWorker<number>({ module: FAST, entry: "parse" }));
  try {
    await parses.warm();
    const parsed = await parses.parse("p", "die", 1_000);
    assert.ok(!parsed.ok && "unavailable" in parsed, JSON.stringify(parsed));
  } finally {
    parses.close();
  }
});
