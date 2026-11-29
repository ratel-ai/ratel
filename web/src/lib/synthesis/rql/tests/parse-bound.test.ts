import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ParsePool } from "../adapters/parse-pool";
import { loadedModuleFile, ParseWorker } from "../adapters/parse-worker";
import { compileRql, countRqlUsage, RQL_LIMITS } from "../compile";
import { compileQuery } from "../domain/compile";
import { ParseBudget } from "../domain/parse-budget";

const NOW = new Date("2026-11-25T12:00:00.000Z");
const FIXTURE = fileURLToPath(new URL("./fixtures/slow-parser.cjs", import.meta.url));
/** The time of a compile around its parse: the guard, the check and the rewrite are linear. */
const MARGIN_MS = 50;

/** A worker's answer without the time it spent in the parser. */
function plain<T extends object>(parsed: T): Omit<T, "parseMs"> {
  const { parseMs: _, ...rest } = parsed as T & { parseMs?: number };
  return rest;
}

function fixtureWorker() {
  return new ParseWorker<number>({ module: FIXTURE, entry: "parse" });
}

function fixturePool(
  options: Partial<ConstructorParameters<typeof ParsePool<number>>[0]> & { budgetMs?: number } = {},
) {
  const { budgetMs = 60_000, ...rest } = options;
  return new ParsePool<number>({
    workers: 2,
    makeWorker: fixtureWorker,
    queueMax: 64,
    queuePerProject: 16,
    queueWaitMs: 5_000,
    budget: new ParseBudget({ budgetMs, windowMs: 60_000, now: () => performance.now() }),
    rememberMs: 0,
    ...rest,
  });
}

/**
 * Counts the ticks of a timer of `everyMs` on this thread while `work` runs: a thread held by a
 * wait gives fewer ticks than the time asks for.
 */
async function ticksDuring(everyMs: number, work: () => Promise<void>) {
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, everyMs);
  const started = performance.now();
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  const ms = performance.now() - started;
  return { ticks, expected: Math.floor(ms / everyMs), ms };
}

test("a parse that does not end in its deadline gives timedOut, and the thread goes on", async () => {
  const worker = fixtureWorker();
  try {
    assert.deepEqual(plain(await worker.parse("abc", 1_000)), { ok: true, value: 3 });
    const started = performance.now();
    assert.deepEqual(plain(await worker.parse("wait", 100)), { ok: false, timedOut: true });
    const ms = performance.now() - started;
    assert.ok(ms >= 99 && ms < 100 + MARGIN_MS, `${ms.toFixed(0)} ms`);
    // The next parse has a worker of its own.
    assert.deepEqual(plain(await worker.parse("abcd", 1_000)), { ok: true, value: 4 });
    assert.deepEqual(plain(await worker.parse("wait", 50)), { ok: false, timedOut: true });
    assert.deepEqual(plain(await worker.parse("wait", 50)), { ok: false, timedOut: true });
    assert.deepEqual(plain(await worker.parse("ab", 1_000)), { ok: true, value: 2 });
  } finally {
    worker.close();
  }
});

test("the thread keeps its timer ticks during 8 parses in a row that reach the deadline", async () => {
  const pool = fixturePool();
  try {
    await pool.warm();
    const { ticks, expected, ms } = await ticksDuring(20, async () => {
      for (let i = 0; i < 8; i += 1) {
        assert.deepEqual(await pool.parse("p", "wait", RQL_LIMITS.parseTimeoutMs), {
          ok: false,
          timedOut: true,
        });
      }
    });
    assert.ok(ms >= 8 * RQL_LIMITS.parseTimeoutMs, `${ms.toFixed(0)} ms`);
    assert.ok(ticks >= 0.9 * expected, `${ticks} ticks of ${expected} in ${ms.toFixed(0)} ms`);
  } finally {
    pool.close();
  }
});

test("an answer that waits behind a held thread still counts when the deadline timer runs first", async () => {
  const worker = fixtureWorker();
  try {
    await worker.warm();
    const parsed = worker.parse("abc", 50);
    // The text is sent; the answer has not reached this thread yet.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    // The thread is held past the deadline: the answer and the timer are both due when it frees.
    const until = performance.now() + 200;
    while (performance.now() < until) {}
    assert.deepEqual(plain(await parsed), { ok: true, value: 3 });
  } finally {
    worker.close();
  }
});

test("a process that parsed once exits by itself: the idle workers hold it open no longer", () => {
  const script = fileURLToPath(new URL("./fixtures/parse-then-end.ts", import.meta.url));
  const run = spawnSync(process.execPath, ["--import", "tsx", script], {
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(run.signal, null, "the process was stopped at the timeout: it did not end");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "3");
});

test("a parse that throws gives the message of its error", async () => {
  const worker = fixtureWorker();
  try {
    const parsed = await worker.parse("fail", 1_000);
    assert.ok(!parsed.ok && "message" in parsed);
    assert.match(parsed.message, /^no parse/);
  } finally {
    worker.close();
  }
});

test("a value with a method comes back as its data", async () => {
  const worker = fixtureWorker();
  try {
    assert.deepEqual(plain(await worker.parse("method", 1_000)), {
      ok: true,
      value: [{ value: "a" }],
    });
  } finally {
    worker.close();
  }
});

test("a statement of another kind is refused by its kind, not by the deadline", async () => {
  const result = await compileRql("set local search_path to pg_catalog, public", { now: NOW });
  assert.ok(!result.ok);
  assert.equal(result.error.code, "not_a_select");
});

test("a package that fails to load gives unavailable at once, also on the next parse", async () => {
  const worker = new ParseWorker<number>({
    module: fileURLToPath(new URL("./fixtures/broken-parser.cjs", import.meta.url)),
    entry: "parse",
  });
  try {
    for (let i = 0; i < 2; i += 1) {
      const started = performance.now();
      const parsed = await worker.parse("abc", 100);
      const ms = performance.now() - started;
      assert.ok(!parsed.ok && "unavailable" in parsed, JSON.stringify(parsed));
      assert.ok(ms < 1_000, `parse ${i}: ${ms.toFixed(0)} ms`);
    }
  } finally {
    worker.close();
  }
});

test("a worker that exits between parses is replaced before the next parse", async () => {
  const worker = fixtureWorker();
  try {
    assert.deepEqual(plain(await worker.parse("quit", 1_000)), { ok: true, value: 4 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = performance.now();
    assert.deepEqual(plain(await worker.parse("abc", 1_000)), { ok: true, value: 3 });
    assert.ok(performance.now() - started < 500);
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
  const pool = fixturePool({ rememberMs: 60_000 });
  try {
    assert.deepEqual(await pool.parse("a", "wait", 50), { ok: false, timedOut: true });
    const started = performance.now();
    assert.deepEqual(await pool.parse("b", "wait", 1_000), { ok: false, timedOut: true });
    assert.ok(performance.now() - started < 20);
    assert.deepEqual(await pool.parse("a", "abc", 1_000), { ok: true, value: 3 });
    // A shorter deadline says nothing of the text: it is not remembered.
    assert.deepEqual(await pool.parse("a", "wait", 30, false), { ok: false, timedOut: true });
  } finally {
    pool.close();
  }
});

test("a project over its parse budget is refused with no parse, and another project is answered at normal speed", async () => {
  const pool = fixturePool({ budgetMs: 2 * RQL_LIMITS.parseTimeoutMs });
  try {
    await pool.warm();
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(await pool.parse("slow", `wait`, RQL_LIMITS.parseTimeoutMs, false), {
        ok: false,
        timedOut: true,
      });
    }
    const started = performance.now();
    const refused = await pool.parse("slow", "abc", 1_000);
    assert.ok(performance.now() - started < 5);
    assert.ok(!refused.ok && "busy" in refused && refused.reason === "budget");
    assert.ok(refused.retryAfterMs > 50_000 && refused.retryAfterMs <= 60_000);
    const other = performance.now();
    assert.deepEqual(await pool.parse("other", "abc", 1_000), { ok: true, value: 3 });
    assert.ok(
      performance.now() - other < MARGIN_MS,
      `${(performance.now() - other).toFixed(0)} ms`,
    );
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
  const pool = fixturePool({ budgetMs: RQL_LIMITS.parseTimeoutMs - 10 });
  try {
    await pool.warm();
    await pool.parse("a", "wait", RQL_LIMITS.parseTimeoutMs, false);
    const after = await pool.parse("a", "abc", 1_000);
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
    { now: NOW },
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
    await pool.warm();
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
    await Promise.all(all);
    assert.deepEqual(order, ["a:1", "b:x", "a:22", "a:333", "a:4444"]);
  } finally {
    pool.close();
  }
});

test("the parses of one project run side by side on the workers of the pool", async () => {
  const pool = fixturePool({ workers: 2 });
  try {
    await pool.warm();
    const started = performance.now();
    await Promise.all([pool.parse("a", "wait", 200, false), pool.parse("a", "wait", 200, false)]);
    const ms = performance.now() - started;
    assert.ok(ms < 400, `${ms.toFixed(0)} ms`);
  } finally {
    pool.close();
  }
});

test("a full queue refuses at once: the queue of the pool and the share of one project", async () => {
  const pool = fixturePool({ workers: 1, queueMax: 3, queuePerProject: 2 });
  try {
    await pool.warm();
    const running = pool.parse("a", "wait", 300, false);
    const queued = [pool.parse("a", "1", 1_000), pool.parse("a", "22", 1_000)];
    const third = await pool.parse("a", "333", 1_000);
    assert.ok(!third.ok && "busy" in third && third.reason === "queue");
    // Another project still has a place, until the queue of the pool is full.
    const other = pool.parse("b", "x", 1_000);
    const full = await pool.parse("c", "y", 1_000);
    assert.ok(!full.ok && "busy" in full && full.reason === "queue");
    assert.deepEqual(await other, { ok: true, value: 1 });
    await Promise.all([running, ...queued]);
  } finally {
    pool.close();
  }
});

test("a parse that waits longer than the queue wait is refused, and leaves the queue", async () => {
  const pool = fixturePool({ workers: 1, queueWaitMs: 50 });
  try {
    await pool.warm();
    const running = pool.parse("a", "wait", 200, false);
    const late = await pool.parse("b", "abc", 1_000);
    assert.ok(!late.ok && "busy" in late && late.reason === "queue");
    await running;
    assert.deepEqual(await pool.parse("b", "abc", 1_000), { ok: true, value: 3 });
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
    { now: NOW },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, "syntax_error");
  assert.match(result.error.message, /more than 250 ms/);
  assert.equal(result.error.fix, "Write a shorter or simpler query.");
});

test("the compiler parses in the worker: a query compiles, and twice the same", async () => {
  const text = "select service_name, count(*) from traces group by service_name";
  const first = await compileRql(text, { now: NOW });
  const second = await compileRql(text, { now: NOW });
  assert.ok(first.ok && second.ok);
  assert.equal(first.sql, second.sql);
});

test("a text at the length cap compiles or is refused within the bound", async () => {
  const items = Array.from({ length: 49 }, (_, i) => `sum(cost_usd) as c${i}`).join(", ");
  const long = `select ${items} from traces where ${"service_name = 'a' or ".repeat(60)}has_error`;
  for (const text of [
    long.slice(0, RQL_LIMITS.maxTextChars),
    `${"(".repeat(150)}${")".repeat(150)}`,
  ]) {
    const started = performance.now();
    await compileRql(text, { now: NOW });
    const ms = performance.now() - started;
    assert.ok(
      ms < RQL_LIMITS.parseTimeoutMs + MARGIN_MS,
      `${text.length} chars: ${ms.toFixed(0)} ms`,
    );
  }
});

test("countRqlUsage parses all the texts within usageParseMs", async () => {
  const texts = Array.from({ length: 200 }, (_, i) => `select sum(cost_usd) as c${i} from traces`);
  const started = performance.now();
  const counted = await countRqlUsage(texts);
  const ms = performance.now() - started;
  assert.ok(ms < RQL_LIMITS.usageParseMs + MARGIN_MS, `${ms.toFixed(0)} ms`);
  assert.ok(Object.keys(counted.uses).length > 0);
});

test("countRqlUsage parses at most usageParseChars characters: the texts after that are skipped", async () => {
  const padded = (text: string) => text.padEnd(RQL_LIMITS.maxTextChars, " ");
  const fit = Math.floor(RQL_LIMITS.usageParseChars / RQL_LIMITS.maxTextChars);
  const first = Array.from({ length: fit }, () => padded("select sum(cost_usd) from traces"));
  const after = padded("select avg(duration_ms) from events");
  assert.deepEqual(await countRqlUsage([...first, after, after]), await countRqlUsage(first));
  // A text over the length cap is never parsed, and takes no place.
  const over = "select max(input_tokens) from sessions".padEnd(RQL_LIMITS.maxTextChars + 1, " ");
  const short = "select avg(duration_ms) from events";
  assert.deepEqual(await countRqlUsage([over, short]), await countRqlUsage([short]));
});
