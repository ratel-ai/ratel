import assert from "node:assert/strict";
import { once } from "node:events";
import { mock, type TestContext } from "node:test";
import type { Worker } from "node:worker_threads";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { RqlPool } from "../adapters/pg-executor";

/** What the RQL tests share: a database the runner can use, with the migrations of the app. */

/** A pool over one PGlite. PGlite has one connection, so a client waits for the one before it. */
export async function pglitePool(): Promise<RqlPool & { end(): Promise<void> }> {
  return pglitePoolOf(await createMigratedPGlite());
}

/**
 * A pool over a PGlite that another fixture made and seeded. PGlite has one session: a
 * transaction of the runner (`begin read only` to `rollback`) runs as a PGlite transaction, so the
 * fixture's own reads of the same PGlite wait for it to end, as they would on another connection
 * of Postgres, and never run inside it as the role `ratel_rql`.
 */
export function pglitePoolOf(db: PGlite): RqlPool & { end(): Promise<void> } {
  let queue: Promise<void> = Promise.resolve();
  return {
    async connect() {
      let release: () => void = () => {};
      const mine = new Promise<void>((resolve) => {
        release = resolve;
      });
      const before = queue;
      queue = before.then(() => mine);
      await before;
      let open: { tx: Transaction; end: () => void; done: Promise<void> } | null = null;
      return {
        async query({ text, values, rowMode }) {
          const options = rowMode ? { rowMode } : {};
          const begin = /^begin( read only)?$/i.exec(text.trim());
          if (begin && !open) {
            open = await transaction(db, Boolean(begin[1]));
            return { rows: [] };
          }
          if (/^(rollback|commit)$/i.test(text.trim()) && open) {
            const { tx, end, done } = open;
            open = null;
            if (!tx.closed) await tx.rollback();
            end();
            await done;
            return { rows: [] };
          }
          const result = await (open?.tx ?? db).query(text, values ?? [], options);
          return { rows: result.rows as unknown[] };
        },
        release: () => release(),
      };
    },
    end: () => db.close(),
  };
}

/** A PGlite transaction held open until `end`: it holds the PGlite's lock until then. */
async function transaction(
  db: PGlite,
  readOnly: boolean,
): Promise<{ tx: Transaction; end: () => void; done: Promise<void> }> {
  let end: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  let ready: (tx: Transaction) => void = () => {};
  const started = new Promise<Transaction>((resolve) => {
    ready = resolve;
  });
  const done = db
    .transaction(async (tx) => {
      if (readOnly) await tx.query("set transaction read only");
      ready(tx);
      await ended;
    })
    // A transaction that failed is rolled back: the runner already read its error.
    .then(
      () => {},
      () => {},
    );
  return { tx: await started, end, done };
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
