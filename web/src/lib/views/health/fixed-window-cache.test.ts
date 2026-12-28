import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createFixedWindowCache,
  type FixedWindowReading,
  fixedWindowCacheKey,
} from "@/lib/views/health/fixed-window-cache";

const FRESH_MS = 1_000;
const STALE_MS = 10_000;

function reading(tag: number): FixedWindowReading {
  return { tag } as unknown as FixedWindowReading;
}

function counter(values: (FixedWindowReading | null)[] = []) {
  let calls = 0;
  const pending: ((value: FixedWindowReading | null) => void)[] = [];
  return {
    get calls() {
      return calls;
    },
    /** Resolves at once with the next value, or `reading(calls)`. */
    now: async () => {
      calls += 1;
      return values.length > 0 ? (values.shift() ?? null) : reading(calls);
    },
    /** Resolves when `release` is called, to hold a computation open. */
    held: () => {
      calls += 1;
      return new Promise<FixedWindowReading | null>((resolve) => pending.push(resolve));
    },
    release(value: FixedWindowReading | null) {
      pending.shift()?.(value);
    },
  };
}

const cache = () => createFixedWindowCache({ freshMs: FRESH_MS, staleMs: STALE_MS, max: 3 });

test("a fresh reading is reused: the detectors run once", async () => {
  const c = cache();
  const compute = counter();
  const first = await c.read("k", 0, compute.now, { waitWhenCold: true });
  const second = await c.read("k", FRESH_MS, compute.now, { waitWhenCold: true });
  assert.equal(compute.calls, 1);
  assert.equal(second, first);
});

test("concurrent cold reads share one computation", async () => {
  const c = cache();
  const compute = counter();
  const a = c.read("k", 0, compute.held, { waitWhenCold: true });
  const b = c.read("k", 0, compute.held, { waitWhenCold: true });
  compute.release(reading(7));
  assert.equal(await a, await b);
  assert.equal(compute.calls, 1);
});

test("cold without waiting: null now, the reading computes in the background for the next load", async () => {
  const c = cache();
  const compute = counter();
  assert.equal(await c.read("k", 0, compute.held, { waitWhenCold: false }), null);
  assert.equal(compute.calls, 1);
  // Still computing: a second load does not start another.
  assert.equal(await c.read("k", 1, compute.held, { waitWhenCold: false }), null);
  assert.equal(compute.calls, 1);
  compute.release(reading(3));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await c.read("k", 2, compute.held, { waitWhenCold: false }), reading(3));
});

test("a stale reading is shown at once while one refresh runs", async () => {
  const c = cache();
  const compute = counter();
  const first = await c.read("k", 0, compute.now, { waitWhenCold: true });
  const stale = await c.read("k", FRESH_MS + 1, compute.held, { waitWhenCold: true });
  assert.equal(stale, first, "the old reading, not a wait");
  await c.read("k", FRESH_MS + 2, compute.held, { waitWhenCold: true });
  assert.equal(compute.calls, 2, "one refresh, however many loads");
  compute.release(reading(9));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    await c.read("k", FRESH_MS + 3, compute.now, { waitWhenCold: true }),
    reading(9),
  );
});

test("past the stale limit a reading is cold again", async () => {
  const c = cache();
  const compute = counter();
  await c.read("k", 0, compute.now, { waitWhenCold: true });
  assert.equal(await c.read("k", STALE_MS + 1, compute.held, { waitWhenCold: false }), null);
  assert.equal(compute.calls, 2);
});

test("a failed reading (null) is kept too, so a project too big for the budget is not retried on every load", async () => {
  const c = cache();
  const compute = counter([null]);
  assert.equal(await c.read("k", 0, compute.now, { waitWhenCold: true }), null);
  assert.equal(await c.read("k", 1, compute.now, { waitWhenCold: true }), null);
  assert.equal(compute.calls, 1);
});

test("a computation that throws is dropped, so the next load tries again", async () => {
  const c = cache();
  let calls = 0;
  const failing = async () => {
    calls += 1;
    throw new Error("boom");
  };
  await assert.rejects(c.read("k", 0, failing, { waitWhenCold: true }));
  await assert.rejects(c.read("k", 1, failing, { waitWhenCold: true }));
  assert.equal(calls, 2);
});

test("a background computation that throws never escapes as an unhandled rejection", async () => {
  const c = cache();
  const failing = async () => {
    throw new Error("boom");
  };
  assert.equal(await c.read("k", 0, failing, { waitWhenCold: false }), null);
  await new Promise((resolve) => setImmediate(resolve));
});

test("the cache holds at most `max` windows, dropping the oldest", async () => {
  const c = cache();
  const compute = counter();
  for (const key of ["a", "b", "c", "d"]) await c.read(key, 0, compute.now, { waitWhenCold: true });
  await c.read("a", 1, compute.now, { waitWhenCold: true });
  assert.equal(compute.calls, 5, "a was dropped and read again");
  await c.read("d", 1, compute.now, { waitWhenCold: true });
  assert.equal(compute.calls, 5, "d is still kept");
});

test("the key tells projects, windows and sources apart", () => {
  const keys = new Set([
    fixedWindowCacheKey("p1", 7),
    fixedWindowCacheKey("p2", 7),
    fixedWindowCacheKey("p1", 30),
    fixedWindowCacheKey("p1", 7, { agentKey: "a" }),
    fixedWindowCacheKey("p1", 7, { mcpServer: "a" }),
    fixedWindowCacheKey("p1", 7, { agentKey: "a", mcpServer: "a" }),
  ]);
  assert.equal(keys.size, 6);
  assert.equal(fixedWindowCacheKey("p1", 7, {}), fixedWindowCacheKey("p1", 7));
});
