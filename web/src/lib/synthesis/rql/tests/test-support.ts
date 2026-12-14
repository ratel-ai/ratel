import assert from "node:assert/strict";
import { once } from "node:events";
import { mock, type TestContext } from "node:test";
import type { Worker } from "node:worker_threads";
import type { RqlCompiled } from "../compile";
import { type ClickHouseSql, printClickHouse } from "../domain/dialect/clickhouse";

/** What the RQL tests share. */

/** The ClickHouse print of a compile result: its SQL, its bound values and the index of its LIMIT. */
export function printed(result: RqlCompiled): ClickHouseSql {
  return printClickHouse(result.query, result.limit);
}

/** A window bound as the ClickHouse print binds it: `2026-11-24 12:00:00.000`. */
export function chTime(iso: string): string {
  return iso.replace("T", " ").replace("Z", "");
}

/**
 * Settles once every promise that needs no I/O has settled: the event loop runs all of them before
 * this callback, however busy the machine is. With `inProcessAstParser`, a query does no I/O before
 * its executor, so after it each query runs or waits for a place. A test then counts them.
 */
export const idle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Stops the clock of this thread for the whole test file: `setTimeout`, `Date` and
 * `performance.now` move only when a test moves them (`mock.timers.tick`). The worker threads keep
 * their own clock.
 */
export function stopClock(): void {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  mock.method(performance, "now", () => Date.now());
}

/**
 * What `work` gives after `ms` of the stopped clock. It fails when `work` ends before, or when it
 * still waits after.
 */
export async function endsAfter<T>(ms: number, work: Promise<T>): Promise<T> {
  const ends: T[] = [];
  void work.then((end) => ends.push(end));
  await idle();
  mock.timers.tick(ms - 1);
  await idle();
  assert.deepEqual(ends, [], `the wait holds for ${ms} ms`);
  mock.timers.tick(1);
  await idle();
  assert.equal(ends.length, 1, `the wait ends after ${ms} ms`);
  return ends[0];
}

/** What `work` gives with no wait: not for the clock, and not for a thread. It fails on a wait. */
export async function endsAtOnce<T>(work: Promise<T>): Promise<T> {
  const ends: T[] = [];
  void work.then((end) => ends.push(end));
  await idle();
  assert.equal(ends.length, 1, "the answer waits for nothing");
  return ends[0];
}

/**
 * Waits for `work`, which needs a message of a worker thread, for as long as the thread takes. A
 * worker and a mocked timer do not keep the process alive, so this does.
 */
export async function fromThread<T>(work: Promise<T>): Promise<T> {
  const alive = setInterval(() => {}, 2 ** 31 - 1);
  try {
    return await work;
  } finally {
    clearInterval(alive);
  }
}

/**
 * The worker threads that start from now to the end of the test, each with the promise of its exit.
 * Node tells of a new thread one turn late, so the turn first lets go the threads that started
 * before, such as the one that compiles the TypeScript of a test file.
 */
export async function startedThreads(t: TestContext): Promise<{ exited: Promise<unknown> }[]> {
  await idle();
  const threads: { exited: Promise<unknown> }[] = [];
  const add = (thread: Worker) => threads.push({ exited: once(thread, "exit") });
  process.on("worker", add);
  t.after(() => process.off("worker", add));
  return threads;
}

/** The cells of `threadSignals`. The fixture parsers use the same numbers. */
const ENTERED = 0;
const GATE = 1;
const SENT = 2;

/**
 * Signals between a test and the threads of a fixture parser, in shared memory: they put the steps
 * of both in order, with no time. Give `cells` to the worker as its `options`.
 */
export function threadSignals() {
  const cells = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT));
  return {
    cells,
    /** How many times a thread came to the place where it says so. */
    entered: () => Atomics.load(cells, ENTERED),
    /** Lets each thread that waits at the gate go on, now and later. */
    openGate() {
      Atomics.store(cells, GATE, 1);
      Atomics.notify(cells, GATE);
    },
    /** Holds this thread until a worker sent its message: this thread did not read it yet. */
    holdUntilSent: () => void Atomics.wait(cells, SENT, 0),
  };
}
