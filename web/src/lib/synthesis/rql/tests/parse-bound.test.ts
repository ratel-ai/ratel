import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ParsePool } from "../adapters/parse-pool";
import { loadedModuleFile, ParseWorker } from "../adapters/parse-worker";
import { parseSqlInProcess } from "../adapters/pgsql-ast-parser";
import { compileRql, countRqlUsage, RQL_LIMITS } from "../compile";
import { compileQuery } from "../domain/compile";
import { ParseBudget } from "../domain/parse-budget";
import {
  endsAfter,
  endsAtOnce,
  fromThread,
  idle,
  printed,
  startedThreads,
  stopClock,
  threadSignals,
} from "./test-support";

/**
 * The bounds of a parse: its deadline, the queue and the budget of its project. The workers are
 * real threads. The clock of this thread stands still unless a test moves it, so a deadline passes
 * only when a test says so, however slow the machine is. A test that moves the clock while a worker
 * parses shows also that the parse does not hold this thread.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");
const FIXTURE = fileURLToPath(new URL("./fixtures/slow-parser.cjs", import.meta.url));

stopClock();

/** A worker's answer without the time it spent in the parser. */
function plain<T extends object>(parsed: T): Omit<T, "parseMs"> {
  const { parseMs: _, ...rest } = parsed as T & { parseMs?: number };
  return rest;
}

function fixtureWorker(signals?: Int32Array) {
  return new ParseWorker<number>({ module: FIXTURE, entry: "parse", options: signals });
}

function fixturePool(
  options: Partial<ConstructorParameters<typeof ParsePool<number>>[0]> & { budgetMs?: number } = {},
) {
  const { budgetMs = Number.POSITIVE_INFINITY, ...rest } = options;
  return new ParsePool<number>({
    workers: 2,
    makeWorker: () => fixtureWorker(),
    queueMax: 64,
    queuePerProject: 16,
    queueWaitMs: 5_000,
    budget: new ParseBudget({ budgetMs, windowMs: 60_000, now: () => performance.now() }),
    rememberMs: 0,
    ...rest,
  });
}

test("a parse that does not end in its deadline gives timedOut, and the next parse has a worker", async () => {
  const worker = fixtureWorker();
  const timesOut = async (deadlineMs: number) => {
    await fromThread(worker.warm());
    assert.deepEqual(await endsAfter(deadlineMs, worker.parse("wait", deadlineMs)), {
      ok: false,
      timedOut: true,
    });
  };
  try {
    assert.deepEqual(plain(await fromThread(worker.parse("abc", 100))), { ok: true, value: 3 });
    await timesOut(100);
    // The next parse has a worker of its own.
    assert.deepEqual(plain(await fromThread(worker.parse("abcd", 100))), { ok: true, value: 4 });
    await timesOut(50);
    await timesOut(50);
    assert.deepEqual(plain(await fromThread(worker.parse("ab", 100))), { ok: true, value: 2 });
  } finally {
    worker.close();
  }
});

test("the thread goes on during 8 parses in a row that reach the deadline", async () => {
  const signals = threadSignals();
  const pool = fixturePool({ makeWorker: () => fixtureWorker(signals.cells) });
  try {
    for (let i = 0; i < 8; i += 1) {
      await fromThread(pool.warm());
      const parsed = pool.parse("p", "wait", RQL_LIMITS.parseTimeoutMs);
      // This thread turns its event loop while the worker is in the parser, and the parse waits.
      while (signals.entered() === i) await idle();
      assert.deepEqual(await endsAfter(RQL_LIMITS.parseTimeoutMs, parsed), {
        ok: false,
        timedOut: true,
      });
    }
  } finally {
    pool.close();
  }
});

test("an answer that waits behind a held thread still counts when the deadline timer runs first", async () => {
  const signals = threadSignals();
  const worker = fixtureWorker(signals.cells);
  try {
    await fromThread(worker.warm());
    const parsed = worker.parse("hold", 50);
    // The text is sent; the worker waits at the gate with it.
    await idle();
    // The thread is held past the deadline: the answer and the timer are both due when it frees.
    signals.openGate();
    signals.holdUntilSent();
    mock.timers.tick(50);
    assert.deepEqual(plain(await fromThread(parsed)), { ok: true, value: 4 });
  } finally {
    worker.close();
  }
});

test("a process that parsed once exits by itself: the idle workers hold it open no longer", () => {
  const script = fileURLToPath(new URL("./fixtures/parse-then-end.ts", import.meta.url));
  const run = spawnSync(process.execPath, ["--import", "tsx", script], {
    encoding: "utf8",
    // tsx holds a process open by itself: after a transform its disk cache missed, it reads the
    // whole cache folder (one for every checkout on this machine) to expire old files. With no
    // disk cache, only the workers can hold the process open.
    env: { ...process.env, TSX_DISABLE_CACHE: "1" },
  });
  // The process stops itself with exit code 9 when something holds it open after its work.
  assert.equal(run.status, 0, `exit code ${run.status} ${run.stderr}`);
  assert.equal(run.stdout.trim(), "3");
});

test("a parse that throws gives the message of its error", async () => {
  const worker = fixtureWorker();
  try {
    const parsed = await fromThread(worker.parse("fail", 1_000));
    assert.ok(!parsed.ok && "message" in parsed);
    assert.match(parsed.message, /^no parse/);
  } finally {
    worker.close();
  }
});

test("a value with a method comes back as its data", async () => {
  const worker = fixtureWorker();
  try {
    assert.deepEqual(plain(await fromThread(worker.parse("method", 1_000))), {
      ok: true,
      value: [{ value: "a" }],
    });
  } finally {
    worker.close();
  }
});

test("a statement of another kind is refused by its kind", async () => {
  const result = await fromThread(
    compileRql("set local search_path to pg_catalog, public", { now: NOW, content: "allowed" }),
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, "not_a_select");
});

test("a package that fails to load gives unavailable at once, also on the next parse", async (t) => {
  const threads = await startedThreads(t);
  const worker = new ParseWorker<number>({
    module: fileURLToPath(new URL("./fixtures/broken-parser.cjs", import.meta.url)),
    entry: "parse",
  });
  try {
    const first = worker.parse("abc", 100);
    await idle();
    await fromThread(threads[0].exited);
    // The first parse ends with the thread, the next one with no new thread: none waits for a limit.
    for (const parse of [first, worker.parse("abc", 100)]) {
      const parsed = await endsAtOnce(parse);
      assert.ok(!parsed.ok && "unavailable" in parsed, JSON.stringify(parsed));
    }
    assert.equal(threads.length, 1);
  } finally {
    worker.close();
  }
});

test("a worker that exits between parses is replaced before the next parse", async (t) => {
  const threads = await startedThreads(t);
  const signals = threadSignals();
  const worker = fixtureWorker(signals.cells);
  try {
    assert.deepEqual(plain(await fromThread(worker.parse("quit", 1_000))), { ok: true, value: 4 });
    while (worker.starting() > 0) await idle();
    assert.equal(threads.length, 2, "the worker and its spare");
    signals.openGate();
    await fromThread(threads[0].exited);
    const next = worker.parse("abc", 1_000);
    await idle();
    assert.equal(threads.length, 3, "the spare takes the parse, and a new spare starts");
    assert.deepEqual(plain(await fromThread(next)), { ok: true, value: 3 });
  } finally {
    worker.close();
  }
});

test("the loaded copy of a package is found under the name a server bundle gives it", () => {
  const file = fileURLToPath(
    new URL("./fixtures/loaded/pgsql-ast-parser-0123abcd/index.cjs", import.meta.url),
  );
  assert.equal(loadedModuleFile("pgsql-ast-parser", ["/app/other/index.js", file]), file);
  assert.equal(
    loadedModuleFile("pgsql-ast-parser", ["/app/pgsql-ast-parser-x/index.js"]),
    undefined,
  );
  assert.equal(loadedModuleFile("pgsql-ast-parser", []), undefined);
});

test("a text that did not parse in time is refused again at once, for a while, for every project", async () => {
  const pool = fixturePool({ rememberMs: 2_000 });
  const timedOut = { ok: false, timedOut: true };
  try {
    await fromThread(pool.warm());
    assert.deepEqual(await endsAfter(50, pool.parse("a", "wait", 50)), timedOut);
    assert.deepEqual(await endsAtOnce(pool.parse("b", "wait", 1_000)), timedOut);
    assert.deepEqual(await fromThread(pool.parse("a", "abc", 1_000)), { ok: true, value: 3 });
    mock.timers.tick(2_000);
    // The while is over. A shorter deadline says nothing of the text: it is not remembered.
    for (let i = 0; i < 2; i += 1) {
      await fromThread(pool.warm());
      assert.deepEqual(await endsAfter(30, pool.parse("a", "wait", 30, false)), timedOut);
    }
  } finally {
    pool.close();
  }
});

test("a project over its parse budget is refused with no parse, and another project is answered", async () => {
  const pool = fixturePool({ budgetMs: 2 * RQL_LIMITS.parseTimeoutMs });
  try {
    for (let i = 0; i < 2; i += 1) {
      await fromThread(pool.warm());
      const parsed = pool.parse("slow", "wait", RQL_LIMITS.parseTimeoutMs, false);
      assert.deepEqual(await endsAfter(RQL_LIMITS.parseTimeoutMs, parsed), {
        ok: false,
        timedOut: true,
      });
    }
    // The two parses count from the end of the first one, one deadline ago.
    assert.deepEqual(await endsAtOnce(pool.parse("slow", "abc", 1_000)), {
      ok: false,
      busy: true,
      retryAfterMs: 60_000 - RQL_LIMITS.parseTimeoutMs,
      reason: "budget",
    });
    assert.deepEqual(await fromThread(pool.parse("other", "abc", 1_000)), { ok: true, value: 3 });
  } finally {
    pool.close();
  }
});

test("the budget counts the time the worker spent in the parser, not the wait for its answer", async () => {
  let clock = 0;
  const budget = new ParseBudget({ budgetMs: 100, windowMs: 60_000, now: () => clock });
  const slowAnswer = {
    // The answer comes 500 ms after the post (a loaded machine), for 2 ms in the parser.
    parse: async (text: string) => {
      clock += 500;
      return { ok: true as const, value: text.length, parseMs: 2 };
    },
    warm: async () => true,
    close: () => {},
  };
  const pool = fixturePool({ workers: 1, makeWorker: () => slowAnswer, budget, now: () => clock });
  for (let i = 0; i < 20; i += 1) {
    assert.deepEqual(await pool.parse("a", "abc", 1_000), { ok: true, value: 3 });
  }
  assert.equal(budget.retryAfterMs("a"), 0, "40 ms of parse time is under the budget");
});

test("a parse that reaches its deadline counts its whole deadline", async () => {
  const pool = fixturePool({ budgetMs: RQL_LIMITS.parseTimeoutMs });
  try {
    await fromThread(pool.warm());
    const parsed = pool.parse("a", "wait", RQL_LIMITS.parseTimeoutMs, false);
    await endsAfter(RQL_LIMITS.parseTimeoutMs, parsed);
    const after = await endsAtOnce(pool.parse("a", "abc", 1_000));
    assert.ok(!after.ok && "busy" in after && after.reason === "budget");
  } finally {
    pool.close();
  }
});

test("the compile of a project over its budget is rql_busy with when to try again", async () => {
  const result = await compileQuery(
    "select count(*) from traces",
    async () => ({
      ok: false,
      busy: true,
      retryAfterMs: 12_300,
      message: "this project used its parse time for this minute",
    }),
    { now: NOW, content: "allowed" },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, "rql_busy");
  assert.equal(result.error.retryAfterMs, 12_300);
  assert.match(result.error.message, /parse time for this minute/);
  assert.equal(result.error.fix, "Try again in 13 seconds.");
});

test("the free workers take the waiting projects in turns", async () => {
  const pool = fixturePool({ workers: 1 });
  try {
    await fromThread(pool.warm());
    const order: string[] = [];
    const parse = (project: string, text: string) =>
      pool.parse(project, text, 1_000).then(() => order.push(`${project}:${text}`));
    // One project queues four texts first; the second project's text waits one turn, not four.
    const all = [
      parse("a", "1"),
      parse("a", "22"),
      parse("a", "333"),
      parse("a", "4444"),
      parse("b", "x"),
    ];
    await fromThread(Promise.all(all));
    assert.deepEqual(order, ["a:1", "b:x", "a:22", "a:333", "a:4444"]);
  } finally {
    pool.close();
  }
});

test("the parses of one project run side by side on the workers of the pool", async () => {
  const pool = fixturePool({ workers: 2 });
  try {
    await fromThread(pool.warm());
    const both = [pool.parse("a", "wait", 200, false), pool.parse("a", "wait", 200, false)];
    // One after the other, they take two deadlines.
    const timedOut = { ok: false, timedOut: true };
    assert.deepEqual(await endsAfter(200, Promise.all(both)), [timedOut, timedOut]);
  } finally {
    pool.close();
  }
});

test("a full queue refuses at once: the queue of the pool and the share of one project", async () => {
  const pool = fixturePool({ workers: 1, queueMax: 3, queuePerProject: 2 });
  try {
    await fromThread(pool.warm());
    const running = pool.parse("a", "wait", 300, false);
    const queued = [pool.parse("a", "1", 1_000), pool.parse("a", "22", 1_000)];
    const third = await endsAtOnce(pool.parse("a", "333", 1_000));
    assert.ok(!third.ok && "busy" in third && third.reason === "queue");
    // Another project still has a place, until the queue of the pool is full.
    const other = pool.parse("b", "x", 1_000);
    const full = await endsAtOnce(pool.parse("c", "y", 1_000));
    assert.ok(!full.ok && "busy" in full && full.reason === "queue");
    assert.deepEqual(await endsAfter(300, running), { ok: false, timedOut: true });
    assert.deepEqual(await fromThread(Promise.all([other, ...queued])), [
      { ok: true, value: 1 },
      { ok: true, value: 1 },
      { ok: true, value: 2 },
    ]);
  } finally {
    pool.close();
  }
});

test("a parse that waits longer than the queue wait is refused, and leaves the queue", async () => {
  const pool = fixturePool({ workers: 1, queueMax: 1, queueWaitMs: 50 });
  try {
    await fromThread(pool.warm());
    const running = pool.parse("a", "wait", 60, false);
    const late = await endsAfter(50, pool.parse("b", "abc", 1_000));
    assert.ok(!late.ok && "busy" in late && late.reason === "queue");
    // The one place of the queue is free again: the next parse waits in it for its turn.
    const next = pool.parse("b", "abcd", 1_000);
    await endsAfter(10, running);
    assert.deepEqual(await fromThread(next), { ok: true, value: 4 });
  } finally {
    pool.close();
  }
});

test("the size and the queue bounds of the pool are the constants of the limits file", () => {
  assert.equal(RQL_LIMITS.parseWorkers, 2);
  assert.equal(RQL_LIMITS.parseQueueMax, 64);
  assert.equal(RQL_LIMITS.parseQueuePerProject, 16);
  assert.equal(RQL_LIMITS.parseQueueWaitMs, 2_000);
  assert.equal(RQL_LIMITS.parseBudgetMsPerMinute, 15_000);
});

test("a package that is not installed gives a parse error, not a throw", async () => {
  const worker = new ParseWorker<number>({ module: "no-such-parser-package", entry: "parse" });
  const parsed = await worker.parse("abc", 100);
  assert.ok(!parsed.ok && "message" in parsed);
  assert.ok("unavailable" in parsed);
  assert.match(parsed.message, /not installed/);
});

test("the compiler refuses a text that it does not read within parseTimeoutMs", async () => {
  assert.equal(RQL_LIMITS.parseTimeoutMs, 250);
  const result = await compileQuery(
    "select count(*) from traces",
    async () => ({ ok: false, timedOut: true, message: "it takes more than 250 ms to read" }),
    { now: NOW, content: "allowed" },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, "syntax_error");
  assert.match(result.error.message, /more than 250 ms/);
  assert.match(result.error.fix ?? "", /^Write a simpler query/);
});

test("the compiler parses in the worker: a query compiles, and twice the same", async () => {
  const text = "select service_name, count(*) from traces group by service_name";
  const first = await fromThread(compileRql(text, { now: NOW, content: "allowed" }));
  const second = await fromThread(compileRql(text, { now: NOW, content: "allowed" }));
  assert.ok(first.ok && second.ok);
  assert.deepEqual(printed(first), printed(second));
});

test("a text at the length cap compiles or is refused, and its parse has the deadline parseTimeoutMs", async (t) => {
  const items = Array.from({ length: 49 }, (_, i) => `sum(cost_usd) as c${i}`).join(", ");
  const long = `select ${items} from traces where ${"service_name = 'a' or ".repeat(60)}has_error`;
  const texts = [
    long.padEnd(RQL_LIMITS.maxTextChars, " "),
    `${"(".repeat(150)}${")".repeat(150)}`.padEnd(RQL_LIMITS.maxTextChars, " "),
  ];
  const [compiled, refused] = await fromThread(
    Promise.all(
      texts.map((text) => compileRql(text, { now: NOW, content: "allowed", project: "cap" })),
    ),
  );
  assert.ok(compiled.ok, JSON.stringify(compiled));
  assert.ok(!refused.ok && /does not parse/.test(refused.error.message), JSON.stringify(refused));
  // The same texts on a parser that never ends: the compile ends at the deadline.
  const stuck = fixtureWorker();
  t.after(() => stuck.close());
  const { parse } = ParseWorker.prototype;
  t.mock.method(ParseWorker.prototype, "parse", (_text: string, deadlineMs: number) =>
    parse.call(stuck, "wait", deadlineMs),
  );
  for (const text of texts) {
    await fromThread(stuck.warm());
    const compile = compileRql(text, { now: NOW, content: "allowed", project: "cap-stuck" });
    const result = await endsAfter(RQL_LIMITS.parseTimeoutMs, compile);
    assert.ok(!result.ok);
    assert.equal(result.error.code, "syntax_error");
    assert.match(result.error.message, /more than 250 ms/);
  }
});

test("countRqlUsage stops its parses after usageParseMs, and gives each one the time left", async (t) => {
  const PARSE_MS = 100;
  const texts = Array.from({ length: 200 }, (_, i) => `select sum(cost_usd) as c${i} from traces`);
  const deadlines: number[] = [];
  t.mock.method(ParseWorker.prototype, "parse", async (text: string, deadlineMs: number) => {
    deadlines.push(deadlineMs);
    mock.timers.tick(PARSE_MS);
    return parseSqlInProcess(text);
  });
  const counted = await fromThread(countRqlUsage(texts, "usage-time"));
  const left = Array.from(
    { length: RQL_LIMITS.usageParseMs / PARSE_MS },
    (_, i) => RQL_LIMITS.usageParseMs - i * PARSE_MS,
  );
  assert.deepEqual(
    deadlines,
    left.map((ms) => Math.min(ms, RQL_LIMITS.parseTimeoutMs)),
  );
  assert.equal(counted.uses["column:cost_usd"], left.length, "the texts after that are skipped");
});

test("countRqlUsage parses at most usageParseChars characters: the texts after that are skipped", async (t) => {
  // A parse takes no time of the budget here: only the count of the characters stops the texts.
  t.mock.method(ParseWorker.prototype, "parse", async (text: string) => parseSqlInProcess(text));
  const count = (texts: string[]) => fromThread(countRqlUsage(texts, "usage-chars"));
  const padded = (text: string) => text.padEnd(RQL_LIMITS.maxTextChars, " ");
  const fit = Math.floor(RQL_LIMITS.usageParseChars / RQL_LIMITS.maxTextChars);
  const first = Array.from({ length: fit }, () => padded("select sum(cost_usd) from traces"));
  const after = padded("select avg(duration_ms) from events");
  const counted = await count([...first, after, after]);
  assert.deepEqual(counted, await count(first));
  assert.equal(counted.uses["column:cost_usd"], fit);
  // A text over the length cap is never parsed, and takes no place.
  const over = "select max(input_tokens) from sessions".padEnd(RQL_LIMITS.maxTextChars + 1, " ");
  const short = "select avg(duration_ms) from events";
  assert.deepEqual(await count([over, short]), await count([short]));
});
