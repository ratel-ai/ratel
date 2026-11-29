import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadedModuleFile, ParseWorker } from "../adapters/parse-worker";
import { compileRql, countRqlUsage, RQL_LIMITS } from "../compile";
import { compileQuery } from "../domain/compile";

const NOW = new Date("2026-11-25T12:00:00.000Z");
const FIXTURE = fileURLToPath(new URL("./fixtures/slow-parser.cjs", import.meta.url));
/** The time of a compile around its parse: the guard, the check and the rewrite are linear. */
const MARGIN_MS = 50;

function fixtureWorker() {
  return new ParseWorker<number>({ module: FIXTURE, entry: "parse" });
}

test("a parse that does not end in its deadline gives timedOut, and the thread goes on", () => {
  const worker = fixtureWorker();
  try {
    assert.deepEqual(worker.parse("abc", 1_000), { ok: true, value: 3 });
    const started = performance.now();
    assert.deepEqual(worker.parse("wait", 100), { ok: false, timedOut: true });
    const ms = performance.now() - started;
    assert.ok(ms >= 100 && ms < 100 + MARGIN_MS, `${ms.toFixed(0)} ms`);
    // The next parse has a worker of its own.
    assert.deepEqual(worker.parse("abcd", 1_000), { ok: true, value: 4 });
    assert.deepEqual(worker.parse("wait", 50), { ok: false, timedOut: true });
    assert.deepEqual(worker.parse("wait", 50), { ok: false, timedOut: true });
    assert.deepEqual(worker.parse("ab", 1_000), { ok: true, value: 2 });
  } finally {
    worker.close();
  }
});

test("a parse that throws gives the message of its error", () => {
  const worker = fixtureWorker();
  try {
    const parsed = worker.parse("fail", 1_000);
    assert.ok(!parsed.ok && "message" in parsed);
    assert.match(parsed.message, /^no parse/);
  } finally {
    worker.close();
  }
});

test("a value with a method comes back as its data", () => {
  const worker = fixtureWorker();
  try {
    assert.deepEqual(worker.parse("method", 1_000), { ok: true, value: [{ value: "a" }] });
  } finally {
    worker.close();
  }
});

test("a statement of another kind is refused by its kind, not by the deadline", () => {
  const result = compileRql("set local search_path to pg_catalog, public", { now: NOW });
  assert.ok(!result.ok);
  assert.equal(result.error.code, "not_a_select");
});

test("a package that fails to load gives unavailable at once, also on the next parse", () => {
  const worker = new ParseWorker<number>({
    module: fileURLToPath(new URL("./fixtures/broken-parser.cjs", import.meta.url)),
    entry: "parse",
  });
  try {
    for (let i = 0; i < 2; i += 1) {
      const started = performance.now();
      const parsed = worker.parse("abc", 100);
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
    assert.deepEqual(worker.parse("quit", 1_000), { ok: true, value: 4 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = performance.now();
    assert.deepEqual(worker.parse("abc", 1_000), { ok: true, value: 3 });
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

test("a text that did not parse in time is refused again at once, for a while", () => {
  const worker = new ParseWorker<number>({ module: FIXTURE, entry: "parse", rememberMs: 60_000 });
  try {
    assert.deepEqual(worker.parse("wait", 50), { ok: false, timedOut: true });
    const started = performance.now();
    assert.deepEqual(worker.parse("wait", 1_000), { ok: false, timedOut: true });
    assert.ok(performance.now() - started < 20);
    assert.deepEqual(worker.parse("abc", 1_000), { ok: true, value: 3 });
  } finally {
    worker.close();
  }
});

test("a package that is not installed gives a parse error, not a throw", () => {
  const worker = new ParseWorker<number>({ module: "no-such-parser-package", entry: "parse" });
  const parsed = worker.parse("abc", 100);
  assert.ok(!parsed.ok && "message" in parsed);
  assert.ok("unavailable" in parsed);
  assert.match(parsed.message, /not installed/);
});

test("the compiler refuses a text that it does not read within parseTimeoutMs", () => {
  assert.equal(RQL_LIMITS.parseTimeoutMs, 250);
  const result = compileQuery(
    "select count(*) from traces",
    () => ({ ok: false, timedOut: true, message: "it takes more than 250 ms to read" }),
    { now: NOW },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, "syntax_error");
  assert.match(result.error.message, /more than 250 ms/);
  assert.equal(result.error.fix, "Write a shorter or simpler query.");
});

test("the compiler parses in the worker: a query compiles, and twice the same", () => {
  const text = "select service_name, count(*) from traces group by service_name";
  const first = compileRql(text, { now: NOW });
  const second = compileRql(text, { now: NOW });
  assert.ok(first.ok && second.ok);
  assert.equal(first.sql, second.sql);
});

test("a text at the length cap compiles or is refused within the bound", () => {
  const items = Array.from({ length: 49 }, (_, i) => `sum(cost_usd) as c${i}`).join(", ");
  const long = `select ${items} from traces where ${"service_name = 'a' or ".repeat(60)}has_error`;
  for (const text of [
    long.slice(0, RQL_LIMITS.maxTextChars),
    `${"(".repeat(150)}${")".repeat(150)}`,
  ]) {
    const started = performance.now();
    compileRql(text, { now: NOW });
    const ms = performance.now() - started;
    assert.ok(
      ms < RQL_LIMITS.parseTimeoutMs + MARGIN_MS,
      `${text.length} chars: ${ms.toFixed(0)} ms`,
    );
  }
});

test("countRqlUsage parses all the texts within usageParseMs", () => {
  const texts = Array.from({ length: 200 }, (_, i) => `select sum(cost_usd) as c${i} from traces`);
  const started = performance.now();
  const counted = countRqlUsage(texts);
  const ms = performance.now() - started;
  assert.ok(ms < RQL_LIMITS.usageParseMs + MARGIN_MS, `${ms.toFixed(0)} ms`);
  assert.ok(Object.keys(counted.uses).length > 0);
});

test("countRqlUsage parses at most usageParseChars characters: the texts after that are skipped", () => {
  const padded = (text: string) => text.padEnd(RQL_LIMITS.maxTextChars, " ");
  const fit = Math.floor(RQL_LIMITS.usageParseChars / RQL_LIMITS.maxTextChars);
  const first = Array.from({ length: fit }, () => padded("select sum(cost_usd) from traces"));
  const after = padded("select avg(duration_ms) from events");
  assert.deepEqual(countRqlUsage([...first, after, after]), countRqlUsage(first));
  // A text over the length cap is never parsed, and takes no place.
  const over = "select max(input_tokens) from sessions".padEnd(RQL_LIMITS.maxTextChars + 1, " ");
  const short = "select avg(duration_ms) from events";
  assert.deepEqual(countRqlUsage([over, short]), countRqlUsage([short]));
});
