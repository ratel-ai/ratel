import type { MessagePort, Worker } from "node:worker_threads";

/**
 * Runs a parse in a worker thread, and settles at the worker's answer or at a deadline, whichever
 * comes first. Nothing waits on the calling thread: it runs other work while the worker parses. A
 * parse that passes the deadline is stopped with its worker, and a new worker starts for the next
 * parse.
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
  /** The worker cannot parse now: the package is missing or does not load. */
  | { ok: false; unavailable: true; message: string };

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
  /** How long a new worker may take to load the package and parse `warmup` before the parse fails. */
  startMs?: number;
}

/** The longest wait for a new worker to load the package. It is no input of a caller. */
const DEFAULT_START_MS = 2_000;

/** How long a package that did not load is not tried again: each parse fails at once. */
const RETRY_START_MS = 30_000;

/**
 * A parser in a worker thread. One parse at a time: a second parse before the first one settles
 * is a fault of the caller (`ParsePool` gives each worker one parse). A second worker loads while
 * the first one parses, so a parse stopped at its deadline costs the next one no start.
 */
export class ParseWorker<T> {
  private current: Slot<T> | undefined;
  private spare: Slot<T> | undefined;
  private broken: { message: string; until: number } | undefined;
  private busy = false;

  constructor(private readonly options: ParseWorkerOptions) {}

  /** Parses `text` in the worker, or gives `timedOut` when no answer came within `deadlineMs`. */
  async parse(text: string, deadlineMs: number): Promise<WorkerParse<T>> {
    if (this.busy) throw new Error("ParseWorker: one parse at a time");
    this.busy = true;
    try {
      const slot = await this.ready();
      if (!slot) {
        return { ok: false, unavailable: true, message: this.broken?.message ?? "no parser" };
      }
      return await this.ask(slot, text, deadlineMs);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Starts the worker and waits until it has loaded the package, so that a deadline counted
   * after it holds the parse alone. False when it does not start.
   */
  async warm(): Promise<boolean> {
    return (await this.ready()) !== undefined;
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
          settle({ ok: false, unavailable: true, message: "the parser gave no answer" });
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

  /** The worker of the next parse, once it has loaded the package; a spare starts to load. */
  private async ready(): Promise<Slot<T> | undefined> {
    if (this.broken && performance.now() < this.broken.until) return undefined;
    if (!this.current) {
      this.current = this.spare ?? this.start();
      this.spare = undefined;
    }
    if (!this.spare) this.spare = this.start();
    const slot = this.current;
    if (!slot) return undefined;
    const state = await slot.ready;
    if (state === "ready" && this.current === slot) return slot;
    if (state === "ready") return this.ready();
    this.fail(
      state === "failed"
        ? `the parser package ${this.options.module} did not load`
        : "the parser did not start in time",
    );
    return undefined;
  }

  /** Stops the workers, and fails each parse at once for `RETRY_START_MS`. */
  private fail(message: string): void {
    this.close();
    this.broken = { message, until: performance.now() + RETRY_START_MS };
    process.emitWarning(`RQL parser: ${message}`);
  }

  /** Stops the worker of `slot`, and forgets it. */
  private drop(slot: Slot<T>): void {
    if (this.current === slot) this.current = undefined;
    if (this.spare === slot) this.spare = undefined;
    stop(slot);
  }

  private start(): Slot<T> | undefined {
    const modulePath = resolveModule(this.options.module);
    if (!modulePath) {
      this.fail(`the parser package ${this.options.module} is not installed`);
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
        port: channel.port2,
      },
      transferList: [channel.port2],
    });
    let started: (state: StartState) => void = () => {};
    const ready = new Promise<StartState>((resolve) => {
      started = resolve;
    });
    const startTimer = setTimeout(() => started("late"), this.options.startMs ?? DEFAULT_START_MS);
    const slot: Slot<T> = { worker, port: channel.port1, serial: 0, ready };
    // A worker never keeps the process alive once it is idle: the start timer ends when it is
    // ready, and a parse keeps the process alive by its own deadline timer. A worker that fails or
    // exits is dropped; a parse it held settles at once as unavailable.
    worker.unref();
    channel.port1.on("message", (message: Answer<T> | { ready: true }) => {
      if ("ready" in message) {
        clearTimeout(startTimer);
        started("ready");
        return;
      }
      slot.pending?.(message);
    });
    // After the listener: a listener refs the port again.
    channel.port1.unref();
    const exit = () => {
      clearTimeout(startTimer);
      started("failed");
      this.drop(slot);
      slot.pending?.(undefined);
    };
    worker.on("error", exit);
    worker.on("exit", exit);
    this.broken = undefined;
    return slot;
  }
}

type StartState = "ready" | "failed" | "late";

type Answer<T> =
  | { serial: number; ok: true; value: T; ms: number }
  | { serial: number; ok: false; message: string; ms: number };

interface Slot<T> {
  worker: Worker;
  port: MessagePort;
  serial: number;
  /** Settles once the worker has loaded the package, failed to, or took too long. */
  ready: Promise<StartState>;
  /** The parse that waits for an answer: called with it, or with undefined when the worker ends. */
  pending?: (answer: Answer<T> | undefined) => void;
}

function stop<T>(slot: Slot<T>): void {
  void slot.worker.terminate();
  slot.port.close();
}

/**
 * The code of the worker. It loads the package, or exits when it cannot, parses each warm-up text
 * (an error is no fault: a warm-up runs the grammar only), and says it is ready. Then it answers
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
for (const text of workerData.warmup) {
  try {
    parser[workerData.entry](text, workerData.options);
  } catch {
    // A warm-up runs the grammar: its result is not used.
  }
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
port.postMessage({ ready: true });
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
