import type { MessagePort, Worker } from "node:worker_threads";
import { RQL_LIMITS } from "../domain/limits";

/**
 * Runs a parse in a worker thread, and settles at the worker's answer or at a deadline, whichever
 * comes first. Nothing waits on the calling thread: it runs other work while the worker parses. A
 * parse that passes the deadline is stopped with its worker, and a new worker starts for the next
 * parse. The worker measures its own start time (`performance.now()` of the thread), so a busy
 * server thread does not make a start late.
 *
 * Node only: the compiler runs on the server. The Node modules load at the first parse
 * (`process.getBuiltinModule`), so a browser bundle that imports the compiler and never runs it
 * still builds.
 */

export type WorkerParse<T> =
  /** `parseMs`: the time the worker spent in the parser, without the wait for its answer. */
  | { ok: true; value: T; parseMs?: number }
  | { ok: false; message: string; parseMs?: number }
  | { ok: false; timedOut: true }
  /**
   * The worker cannot parse now: it starts, or the package is missing or does not load. `taken`:
   * a ready worker took the text and ended with no answer, so the text may be its cause.
   */
  | { ok: false; unavailable: true; message: string; taken?: true };

/** The source of a worker: it reads `workerData.module` and parses with its `entry` function. */
export interface ParseWorkerOptions {
  /** The package the worker loads, resolved from this file or from the working folder. */
  module: string;
  /** The function of the package that parses: `(text, options) => value`. It may throw. */
  entry: string;
  /** The second argument of `entry`. */
  options?: unknown;
  /**
   * Texts the worker parses after it loads the package and before it says it is ready. A grammar
   * that never ran is 10 to 20 times slower on its first parse, and the deadline of a parse counts
   * only the time after ready: the warm-up keeps that cold parse out of each deadline.
   */
  warmup?: readonly string[];
  /**
   * How long a parse waits for a worker that starts (`RQL_LIMITS.parseStartMs`). Then the parse is
   * `unavailable`, and the worker goes on with its start. A start longer than this is slow.
   */
  startMs?: number;
  /** A worker not ready after this time is stopped: a failed start (`parseStartGiveUpMs`). */
  startGiveUpMs?: number;
  /** The time after a first failed start before the next start (`parseRestartFirstMs`). */
  restartFirstMs?: number;
  /** The longest time between two failed starts (`parseRestartMaxMs`). */
  restartMaxMs?: number;
  /** Told of each start, late start and failed start. It must not throw. */
  onEvent?: (event: ParserEvent) => void;
}

/** What the parser tells its owner: the owner logs it. */
export type ParserEvent =
  /**
   * A worker is ready. `startMs`: the time the worker measured to load and warm up, without the
   * wait of the server's thread. `slow`: longer than `startMs` of the options. `warmedTexts`: the
   * warm-up texts the worker parsed before it said it is ready. Zero is a worker that starts cold.
   */
  | { kind: "ready"; startMs: number; waitedMs: number; slow: boolean; warmedTexts: number }
  /** A parse stopped its wait for a worker that starts. The worker goes on with its start. */
  | { kind: "late"; waitedMs: number }
  /** A worker did not start. The next start comes in `retryInMs`. */
  | {
      kind: "start_failed";
      reason: "not_installed" | "failed" | "gave_up";
      message: string;
      waitedMs: number;
      failures: number;
      retryInMs: number;
    }
  /** No worker could parse: the text was parsed in the server's process (`ParsePool`). */
  | { kind: "fallback"; reason: string; project: string; parseMs: number };

/**
 * A parser in a worker thread. One parse at a time: a second parse before the first one settles
 * is a fault of the caller (`ParsePool` gives each worker one parse). A spare worker starts once
 * the first one is ready, so a parse stopped at its deadline costs the next one no start.
 *
 * A worker that starts late is not stopped: the parses that come before it is ready are
 * `unavailable` (the pool parses them in the server's process), and it takes the parses after.
 * A worker that does not start is tried again after `restartFirstMs`, then after twice that time
 * on each failure in a row, up to `restartMaxMs`.
 */
export class ParseWorker<T> {
  private current: Slot<T> | undefined;
  private spare: Slot<T> | undefined;
  /** The failed starts in a row, and the time before which no worker starts. */
  private failures = 0;
  private retryAt = 0;
  private lastFailure: string | undefined;
  private busy = false;
  private readonly limits: {
    startMs: number;
    startGiveUpMs: number;
    restartFirstMs: number;
    restartMaxMs: number;
  };

  constructor(private readonly options: ParseWorkerOptions) {
    this.limits = {
      startMs: options.startMs ?? RQL_LIMITS.parseStartMs,
      startGiveUpMs: options.startGiveUpMs ?? RQL_LIMITS.parseStartGiveUpMs,
      restartFirstMs: options.restartFirstMs ?? RQL_LIMITS.parseRestartFirstMs,
      restartMaxMs: options.restartMaxMs ?? RQL_LIMITS.parseRestartMaxMs,
    };
  }

  /**
   * Parses `text` in the worker, or gives `timedOut` when no answer came within `deadlineMs`. With
   * no worker ready within `startMs`, it gives `unavailable`.
   */
  async parse(text: string, deadlineMs: number): Promise<WorkerParse<T>> {
    if (this.busy) throw new Error("ParseWorker: one parse at a time");
    this.busy = true;
    try {
      const slot = await this.ready(this.limits.startMs, true);
      if (!slot) {
        return {
          ok: false,
          unavailable: true,
          message: this.lastFailure ?? "the parser is starting",
        };
      }
      return await this.ask(slot, text, deadlineMs);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Starts the worker and waits until it has loaded the package, at most `waitMs`, so that a
   * deadline counted after it holds the parse alone. False when it is not ready.
   */
  async warm(waitMs = Number.POSITIVE_INFINITY): Promise<boolean> {
    return (await this.ready(waitMs, false)) !== undefined;
  }

  /** The workers that are starting now. */
  starting(): number {
    return [this.current, this.spare].filter((slot) => slot?.state === "starting").length;
  }

  /** Stops both workers. The next parse starts new ones. */
  close(): void {
    for (const slot of [this.current, this.spare]) if (slot) stop(slot);
    this.current = undefined;
    this.spare = undefined;
  }

  /** Sends `text` to the worker of `slot`, and settles at its answer, its exit or the deadline. */
  private ask(slot: Slot<T>, text: string, deadlineMs: number): Promise<WorkerParse<T>> {
    return new Promise((resolve) => {
      slot.serial += 1;
      const serial = slot.serial;
      let settled = false;
      const timer = setTimeout(
        () => {
          // A thread held past the deadline runs this timer before it reads an answer that came
          // in time: the answer has one more turn of the event loop.
          setImmediate(() => {
            if (settled) return;
            // Stopped with its worker: the spare takes the next parse.
            this.drop(slot);
            settle({ ok: false, timedOut: true });
          });
        },
        Math.max(0, deadlineMs),
      );
      const settle = (parsed: WorkerParse<T>) => {
        settled = true;
        clearTimeout(timer);
        slot.pending = undefined;
        resolve(parsed);
      };
      slot.pending = (answer) => {
        if (answer === undefined || answer.serial !== serial) {
          this.drop(slot);
          settle({
            ok: false,
            unavailable: true,
            message: "the parser gave no answer",
            taken: true,
          });
          return;
        }
        settle(
          answer.ok
            ? { ok: true, value: answer.value, parseMs: answer.ms }
            : { ok: false, message: answer.message, parseMs: answer.ms },
        );
      };
      slot.port.postMessage({ serial, text });
    });
  }

  /**
   * The worker of the next parse once it is ready, or undefined when none is ready within
   * `waitMs`. A worker that a parse waited for in vain once (`late`) makes no parse wait again.
   */
  private async ready(waitMs: number, parse: boolean): Promise<Slot<T> | undefined> {
    for (;;) {
      const slot = this.current ?? this.next();
      if (!slot) return undefined;
      if (slot.state === "ready") return slot;
      if (parse && slot.late) return undefined;
      const state = await within(slot.ready, waitMs);
      if (state === "ready") {
        if (this.current === slot) return slot;
        continue;
      }
      if (state === "waiting" && parse && slot.state === "starting" && !slot.late) {
        slot.late = true;
        this.options.onEvent?.({ kind: "late", waitedMs: performance.now() - slot.startedAt });
      }
      return undefined;
    }
  }

  /** The spare as the current worker, or a new one when no start failed recently. */
  private next(): Slot<T> | undefined {
    if (this.spare) {
      this.current = this.spare;
      this.spare = undefined;
      if (this.current.state === "ready") this.spare = this.start();
      return this.current;
    }
    if (performance.now() < this.retryAt) return undefined;
    this.current = this.start();
    return this.current;
  }

  /** A worker is ready: no failure in a row, and the spare starts now. */
  private started(slot: Slot<T>, startMs: number, warmedTexts: number): void {
    this.failures = 0;
    this.lastFailure = undefined;
    this.options.onEvent?.({
      kind: "ready",
      startMs,
      waitedMs: performance.now() - slot.startedAt,
      slow: startMs > this.limits.startMs,
      warmedTexts,
    });
    if (this.current === slot && !this.spare) this.spare = this.start();
  }

  /** A start failed: the next start waits a time that doubles on each failure in a row. */
  private failed(
    reason: "not_installed" | "failed" | "gave_up",
    message: string,
    startedAt: number,
  ): void {
    this.failures += 1;
    const retryInMs = Math.min(
      this.limits.restartFirstMs * 2 ** (this.failures - 1),
      this.limits.restartMaxMs,
    );
    this.retryAt = performance.now() + retryInMs;
    this.lastFailure = message;
    this.options.onEvent?.({
      kind: "start_failed",
      reason,
      message,
      waitedMs: performance.now() - startedAt,
      failures: this.failures,
      retryInMs,
    });
  }

  /** Stops the worker of `slot`, and forgets it. */
  private drop(slot: Slot<T>): void {
    if (this.current === slot) this.current = undefined;
    if (this.spare === slot) this.spare = undefined;
    stop(slot);
  }

  private start(): Slot<T> | undefined {
    const startedAt = performance.now();
    const modulePath = resolveModule(this.options.module);
    if (!modulePath) {
      this.failed(
        "not_installed",
        `the parser package ${this.options.module} is not installed`,
        startedAt,
      );
      return undefined;
    }
    const { MessageChannel, Worker } = process.getBuiltinModule("node:worker_threads");
    const channel = new MessageChannel();
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        modulePath,
        entry: this.options.entry,
        options: this.options.options,
        warmup: this.options.warmup ?? [],
        // The wall time of the start: the thread gives its own start time from it.
        startedAtEpochMs: performance.timeOrigin + startedAt,
        port: channel.port2,
      },
      transferList: [channel.port2],
    });
    let settle: (state: "ready" | "failed") => void = () => {};
    const ready = new Promise<"ready" | "failed">((resolve) => {
      settle = resolve;
    });
    const slot: Slot<T> = {
      worker,
      port: channel.port1,
      serial: 0,
      ready,
      state: "starting",
      startedAt,
      late: false,
    };
    const end = (reason: "failed" | "gave_up", message: string) => {
      clearTimeout(giveUp);
      const wasStarting = slot.state === "starting";
      slot.state = "failed";
      settle("failed");
      this.drop(slot);
      slot.pending?.(undefined);
      if (wasStarting) this.failed(reason, message, startedAt);
    };
    // This timer keeps the process alive while the worker starts; nothing else does.
    const giveUp = setTimeout(
      () => end("gave_up", `the parser did not start in ${this.limits.startGiveUpMs} ms`),
      this.limits.startGiveUpMs,
    );
    // A worker never keeps the process alive once it is idle: a parse keeps the process alive by
    // its own deadline timer. A worker that fails or exits is dropped; a parse it held settles at
    // once as unavailable.
    worker.unref();
    channel.port1.on("message", (message: Answer<T> | Ready) => {
      if ("ready" in message) {
        clearTimeout(giveUp);
        if (slot.state !== "starting") return;
        slot.state = "ready";
        settle("ready");
        this.started(slot, message.ms, message.warmed);
        return;
      }
      slot.pending?.(message);
    });
    // After the listener: a listener refs the port again.
    channel.port1.unref();
    const exit = () => {
      if (slot.state === "failed") return;
      end("failed", `the parser package ${this.options.module} did not load`);
    };
    worker.on("error", exit);
    worker.on("exit", exit);
    return slot;
  }
}

/**
 * `ready` or `waiting` after `ms`. A thread held past `ms` runs the timer before it reads a ready
 * message that came in time: the message has one more turn of the event loop.
 */
function within(
  ready: Promise<"ready" | "failed">,
  ms: number,
): Promise<"ready" | "failed" | "waiting"> {
  if (ms === Number.POSITIVE_INFINITY) return ready;
  return new Promise((resolve) => {
    const timer = setTimeout(() => setImmediate(() => resolve("waiting")), Math.max(0, ms));
    void ready.then((state) => {
      clearTimeout(timer);
      resolve(state);
    });
  });
}

/** The worker is ready: the time of its start, and the warm-up texts it parsed. */
interface Ready {
  ready: true;
  ms: number;
  warmed: number;
}

type Answer<T> =
  | { serial: number; ok: true; value: T; ms: number }
  | { serial: number; ok: false; message: string; ms: number };

interface Slot<T> {
  worker: Worker;
  port: MessagePort;
  serial: number;
  /** Settles once the worker has loaded the package, or failed to. */
  ready: Promise<"ready" | "failed">;
  state: "starting" | "ready" | "failed";
  /** When the server's thread started the worker (`performance.now()`). */
  startedAt: number;
  /** A parse waited for this worker in vain: the next parses do not wait for it. */
  late: boolean;
  /** The parse that waits for an answer: called with it, or with undefined when the worker ends. */
  pending?: (answer: Answer<T> | undefined) => void;
}

function stop<T>(slot: Slot<T>): void {
  void slot.worker.terminate();
  slot.port.close();
}

/**
 * The code of the worker. It loads the package, or exits when it cannot, parses each warm-up text
 * (an error is no fault: a warm-up runs the grammar only), and says it is ready, with the count of
 * the texts it parsed. Then it answers
 * each text with the result of `entry`: the value, or the message of the error it threw. Each text
 * gets an answer.
 */
const WORKER_SOURCE = `
const { workerData } = require("node:worker_threads");
const port = workerData.port;
let parser;
try {
  parser = require(workerData.modulePath);
} catch {
  process.exit(1);
}
let warmed = 0;
for (const text of workerData.warmup) {
  try {
    parser[workerData.entry](text, workerData.options);
  } catch {
    // A warm-up runs the grammar: its result is not used.
  }
  warmed += 1;
}
port.on("message", ({ serial, text }) => {
  let answer;
  const started = performance.now();
  try {
    answer = { serial, ok: true, value: parser[workerData.entry](text, workerData.options) };
  } catch (error) {
    answer = { serial, ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  answer.ms = performance.now() - started;
  try {
    port.postMessage(answer);
  } catch {
    // A value with a method (a lexer token has its own toString) is sent as its plain data.
    try {
      port.postMessage({ serial, ok: true, value: JSON.parse(JSON.stringify(answer.value)), ms: answer.ms });
    } catch (error) {
      port.postMessage({ serial, ok: false, message: "the parse result cannot be sent", ms: answer.ms });
    }
  }
});
port.postMessage({ ready: true, ms: performance.timeOrigin + performance.now() - workerData.startedAtEpochMs, warmed });
`;

/**
 * The file of a package: resolved from this file's folder or from the working folder, else the
 * copy that this process has loaded. A server bundle loads an external package under a name of
 * its own (`<name>-<hash>`), so only the loaded copy names its file there.
 */
function resolveModule(name: string): string | undefined {
  const { createRequire } = process.getBuiltinModule("node:module");
  const { join } = process.getBuiltinModule("node:path");
  for (const base of [import.meta.url, join(process.cwd(), "package.json")]) {
    try {
      return createRequire(base).resolve(name);
    } catch {
      // The next base.
    }
  }
  return loadedModuleFile(name, Object.keys(createRequire(import.meta.url).cache));
}

/**
 * The main file of the package `name` among loaded files: the first file in a folder named `name`
 * or `name-<hex>`, resolved to the package's main file. Undefined when none is loaded.
 */
export function loadedModuleFile(name: string, files: readonly string[]): string | undefined {
  const { createRequire } = process.getBuiltinModule("node:module");
  const { sep } = process.getBuiltinModule("node:path");
  const folder = new RegExp(
    `${escapePattern(sep)}${escapePattern(name)}(-[0-9a-f]+)?${escapePattern(sep)}`,
  );
  for (const file of files) {
    const match = folder.exec(file);
    if (!match) continue;
    try {
      return createRequire(import.meta.url).resolve(
        file.slice(0, match.index + match[0].length - 1),
      );
    } catch {
      // The next file.
    }
  }
  return undefined;
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
