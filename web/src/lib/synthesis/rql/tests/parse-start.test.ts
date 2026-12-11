import assert from "node:assert/strict";
import { mock, test } from "node:test";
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
import {
  endsAfter,
  endsAtOnce,
  fromThread,
  idle,
  startedThreads,
  stopClock,
  threadSignals,
} from "./test-support";

/**
 * The root cause of "the parser did not start in time" in production: on a new task with half a
 * CPU, a worker took longer than its fixed start limit. The worker was stopped, and each parse
 * failed for 30 s. A late worker is now kept and used once it is ready, a parse with no ready
 * worker runs in this process, and a failed start is tried again after a delay that grows.
 *
 * The workers are real threads. A slow start is a worker that waits for the test (`slowStart`), and
 * the clock of this thread stands still unless a test moves it: no limit passes because the machine
 * is slow, and none holds because it is fast.
 */

const SLOW_START = fileURLToPath(new URL("./fixtures/slow-start-parser.cjs", import.meta.url));
const FAST = fileURLToPath(new URL("./fixtures/slow-parser.cjs", import.meta.url));
const BROKEN = fileURLToPath(new URL("./fixtures/broken-parser.cjs", import.meta.url));

stopClock();

/** The fixture parsers give the length of the text: the in-process parse gives its negative. */
const inProcess = (text: string) => ({ ok: true as const, value: -text.length });

function recorder() {
  const events: ParserEvent[] = [];
  return { events, onEvent: (event: ParserEvent) => events.push(event) };
}

/**
 * A worker that is ready only after `signals.openGate()`. By its own clock, its start takes
 * `tookMs`.
 */
function slowStart(
  { startMs, tookMs = startMs }: { startMs: number; tookMs?: number },
  onEvent?: (event: ParserEvent) => void,
) {
  const signals = threadSignals();
  const worker = new ParseWorker<number>({
    module: SLOW_START,
    entry: "parse",
    options: { signals: signals.cells, startMs: tookMs },
    startMs,
    onEvent,
  });
  return { signals, worker };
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
    budget: new ParseBudget({
      budgetMs: Number.POSITIVE_INFINITY,
      windowMs: 60_000,
      now: () => performance.now(),
    }),
    rememberMs: 0,
    fallback: inProcess,
    ...options,
  });
}

test("a worker that is ready after the start limit is kept, and takes the next parse", async () => {
  const { events, onEvent } = recorder();
  const { signals, worker } = slowStart({ startMs: 100, tookMs: 600 }, onEvent);
  try {
    // The parse waits for the start limit, and no longer.
    const first = await endsAfter(100, worker.parse("abc", 1_000));
    assert.ok(!first.ok && "unavailable" in first, JSON.stringify(first));
    signals.openGate();
    assert.equal(await fromThread(worker.warm()), true, "the late worker finishes its start");
    const second = await fromThread(worker.parse("abcd", 1_000));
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
  const { worker } = slowStart({ startMs: 100 });
  try {
    await endsAfter(100, worker.parse("abc", 1_000));
    const second = await endsAtOnce(worker.parse("abc", 1_000));
    assert.ok(!second.ok && "unavailable" in second);
  } finally {
    worker.close();
  }
});

test("a worker that does not start is stopped after the give-up limit, and its start failed", async () => {
  const { events, onEvent } = recorder();
  const { worker } = slowStart({ startMs: 100 }, onEvent);
  try {
    assert.equal(await endsAfter(RQL_LIMITS.parseStartGiveUpMs, worker.warm()), false);
    assert.equal(worker.starting(), 0);
    const [failed] = events;
    assert.ok(failed?.kind === "start_failed" && failed.reason === "gave_up");
  } finally {
    worker.close();
  }
});

test("the pool parses in this process when no worker is ready, and says so", async () => {
  const { events, onEvent } = recorder();
  const { signals, worker } = slowStart({ startMs: 50 }, onEvent);
  const parses = pool(() => worker, { onEvent });
  try {
    assert.deepEqual(await endsAfter(50, parses.parse("p1", "abc", 1_000)), {
      ok: true,
      value: -3,
    });
    const fallback = events.find((event) => event.kind === "fallback");
    assert.ok(fallback?.kind === "fallback");
    assert.equal(fallback.project, "p1");
    // Once the worker is ready, the parse runs in it again.
    signals.openGate();
    assert.equal(await fromThread(parses.warm()), true);
    assert.deepEqual(await fromThread(parses.parse("p1", "abc", 1_000)), { ok: true, value: 3 });
  } finally {
    parses.close();
  }
});

test("the pool parses in this process when the parser package does not load", async () => {
  const parses = pool(() => new ParseWorker<number>({ module: BROKEN, entry: "parse" }));
  try {
    for (let i = 0; i < 3; i += 1) {
      assert.deepEqual(await fromThread(parses.parse("p", "abcd", 1_000)), {
        ok: true,
        value: -4,
      });
    }
  } finally {
    parses.close();
  }
});

test("a caller can refuse the in-process parse: it gets unavailable", async () => {
  const parses = pool(() => new ParseWorker<number>({ module: BROKEN, entry: "parse" }));
  try {
    const parsed = await fromThread(parses.parse("p", "abcd", 1_000, true, false));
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
    await fromThread(worker.parse("abc", 100));
    assert.equal(failedStarts().length, 1);
    for (const [failures, delayMs] of [50, 100, 150, 150].entries()) {
      // In the delay: no new start.
      mock.timers.tick(delayMs - 1);
      await endsAtOnce(worker.parse("abc", 100));
      assert.equal(failedStarts().length, failures + 1, `no start before ${delayMs} ms`);
      mock.timers.tick(1);
      await fromThread(worker.parse("abc", 100));
      assert.equal(failedStarts().length, failures + 2, `a start after ${delayMs} ms`);
    }
    const delays = failedStarts().map((event) =>
      event.kind === "start_failed" ? event.retryInMs : 0,
    );
    assert.deepEqual(delays, [50, 100, 150, 150, 150]);
  } finally {
    worker.close();
  }
});

test("the spare starts after the first worker is ready, not at the same time", async (t) => {
  const threads = await startedThreads(t);
  const { signals, worker } = slowStart({ startMs: 100 });
  try {
    const parsed = worker.parse("abc", 1_000);
    await idle();
    assert.equal(worker.starting(), 1, "one worker starts before the first is ready");
    assert.equal(threads.length, 1);
    signals.openGate();
    await fromThread(parsed);
    assert.equal(threads.length, 2, "the spare starts once the first is ready");
    // The spare is ready too: no worker starts any more.
    while (worker.starting() > 0) await idle();
    assert.equal(threads.length, 2);
  } finally {
    worker.close();
  }
});

test("the worker measures its own start: a held server thread makes no late start", async () => {
  const { events, onEvent } = recorder();
  const { signals, worker } = slowStart({ startMs: 100, tookMs: 30 }, onEvent);
  try {
    const parsed = worker.parse("abc", 1_000);
    while (signals.entered() === 0) await idle();
    // The thread is held past the start limit while the worker loads: the message of the worker and
    // the timer of the limit are both due when it frees.
    signals.openGate();
    signals.holdUntilSent();
    mock.timers.tick(400);
    const result = await fromThread(parsed);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.value, 3);
    assert.equal(events.filter((event) => event.kind === "late").length, 0);
    const ready = events.find((event) => event.kind === "ready");
    assert.ok(ready?.kind === "ready");
    assert.equal(Math.round(ready.startMs), 30, "the time of the worker");
    assert.equal(ready.waitedMs, 400, "the time of the held thread");
    assert.equal(ready.slow, false);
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
    await fromThread(worker.warm());
    for (const text of texts) {
      const inWorker = await fromThread(worker.parse(text, 5_000));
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
    await fromThread(parses.warm());
    const parsed = await fromThread(parses.parse("p", "die", 1_000));
    assert.ok(!parsed.ok && "unavailable" in parsed, JSON.stringify(parsed));
  } finally {
    parses.close();
  }
});
